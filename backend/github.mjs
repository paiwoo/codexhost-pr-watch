// Adapted from Every's ce-babysit-pr snapshot semantics. See NOTICE and LICENSE.
import { createHash } from 'node:crypto';
import { isTeam } from './feedback.mjs';

const fullSha = /^[0-9a-f]{40}$/;
const repoName = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const clean = (s) =>
  String(s ?? '')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 180);

export function parsePull(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  const match =
    /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|checks|commits)?)?(?:[?#][^\s]*)?$/i.exec(
      s,
    ) ?? /^([^/#]+\/[^/#]+)#([1-9]\d{0,9})$/.exec(s);
  if (!match || !repoName.test(match[1]) || /\/\.{1,2}$/.test(match[1]) || Number(match[2]) > 2147483647) {
    throw new Error('invalid');
  }
  const repo = match[1].toLowerCase();
  return {
    key: `${repo}#${match[2]}`,
    repo,
    number: Number(match[2]),
    url: `https://github.com/${repo}/pull/${match[2]}`,
  };
}

// The shared number lookup still returns historical PRs after a repository disables new ones.
const query = `query PRWatch($owner:String!, $name:String!, $number:Int!, $after:String) {
  viewer { id login }
  repository(owner:$owner,name:$name) {
    id nameWithOwner visibility
    latestRelease { tagName tagCommit { oid } isPrerelease isDraft publishedAt }
    pullRequest: issueOrPullRequest(number:$number) {
      __typename
      ... on PullRequest {
        id number title state createdAt isDraft viewerDidAuthor mergedAt mergeCommit { oid }
        headRefName headRefOid baseRefOid baseRefName mergeable mergeStateStatus reviewDecision
        headRepository { id nameWithOwner viewerPermission defaultBranchRef { name } }
        timelineItems(last:1,itemTypes:[CLOSED_EVENT]) { nodes { ... on ClosedEvent { closer { __typename ... on Commit { oid repository { visibility nameWithOwner } } } } } }
        comments(last:25) { nodes { id url updatedAt authorAssociation author { login __typename } } }
        reviews(last:25) { nodes { id url updatedAt state authorAssociation author { login __typename } } }
        reviewThreads(first:100,after:$after) {
          pageInfo { hasNextPage endCursor }
          nodes { id isResolved isOutdated comments(last:1) { nodes { id url updatedAt authorAssociation author {login __typename} } } }
        }
        commits(last:1) { nodes { commit { oid statusCheckRollup { state } } } }
      }
    }
  }
}`;

// Only carry structured permalinks. A feedback link never participates in the delivery decision.
function discussion(ref, pr, viewer, threads) {
  const result = {};
  const items = [
    ...(pr.comments?.nodes || []),
    ...(pr.reviews?.nodes || []),
    ...threads.filter((t) => !t.isResolved && !t.isOutdated).map((t) => t.comments.nodes.at(-1)),
  ];
  for (const item of items) {
    const login = item?.author?.login;
    if (
      !login ||
      item.author.__typename === 'Bot' ||
      /\[bot\]$/i.test(login) ||
      !Number.isFinite(Date.parse(item.updatedAt))
    )
      continue;
    const [base, anchor, extra] = (item.url || '').split('#');
    if (
      extra !== undefined ||
      base.toLowerCase() !== ref.url ||
      !/^(issuecomment-|pullrequestreview-|discussion_r)\d+$/.test(anchor)
    )
      continue;
    const type = login === viewer.login ? 'mine' : isTeam(item.authorAssociation) ? 'team' : 'peer';
    if (!result[type] || Date.parse(item.updatedAt) >= Date.parse(result[type].at))
      result[type] = { author: clean(login), at: item.updatedAt, anchor };
  }
  return result;
}

export async function inspectPull(target, api, signal) {
  const ref = parsePull(target.key);
  const [owner, name] = ref.repo.split('/');
  const args = [
    'graphql',
    '-f',
    `query=${query}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `number=${ref.number}`,
  ];
  const threads = [];
  let cursor, first;
  for (;;) {
    const response = await api(cursor ? [...args, '-f', `after=${cursor}`] : args, signal);
    if (response?.errors?.length) throw new Error('github');
    const { repository, viewer } = response?.data ?? {};
    const pr = repository?.pullRequest;
    if (pr?.__typename !== 'PullRequest') throw new Error('notFound');
    if (
      repository.nameWithOwner.toLowerCase() !== ref.repo ||
      pr.number !== ref.number ||
      !pr.id ||
      !viewer?.login
    ) {
      throw new Error('identity');
    }
    first ??= {
      pr,
      viewer,
      repoId: repository.id,
      release: repository.latestRelease,
      visibility: repository.visibility,
    };
    if (
      first.pr.id !== pr.id ||
      first.repoId !== repository.id ||
      first.visibility !== repository.visibility ||
      first.viewer.id !== viewer.id ||
      first.viewer.login !== viewer.login ||
      first.pr.viewerDidAuthor !== pr.viewerDidAuthor ||
      first.pr.headRepository?.id !== pr.headRepository?.id ||
      first.pr.headRepository?.nameWithOwner !== pr.headRepository?.nameWithOwner ||
      first.pr.headRepository?.defaultBranchRef?.name !== pr.headRepository?.defaultBranchRef?.name ||
      first.pr.headRepository?.viewerPermission !== pr.headRepository?.viewerPermission ||
      first.pr.headRefName !== pr.headRefName ||
      first.pr.baseRefName !== pr.baseRefName ||
      first.pr.isDraft !== pr.isDraft
    )
      throw new Error('identity');
    if (
      first.pr.headRefOid !== pr.headRefOid ||
      first.pr.state !== pr.state ||
      first.pr.baseRefOid !== pr.baseRefOid
    )
      throw new Error('changed');
    if (pr.state !== 'OPEN') break;
    const page = pr.reviewThreads;
    threads.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor || threads.length >= 500)
      throw new Error('large');
    cursor = page.pageInfo.endCursor;
  }
  const { pr, viewer, repoId, release } = first;
  const base = {
    title: clean(pr.title),
    node: pr.id,
    head: pr.headRefOid ?? null,
    signals: [],
    stage: 'closed',
    ...(first.visibility === 'PUBLIC'
      ? {
          discussion: discussion(ref, pr, viewer, threads),
          ...(pr.viewerDidAuthor === true && viewer.id ? { publicAccount: viewer.id } : {}),
        }
      : {}),
  };
  if (pr.state === 'CLOSED') {
    const by = pr.timelineItems?.nodes?.at(-1)?.closer;
    if (
      by?.__typename === 'Commit' &&
      fullSha.test(by.oid) &&
      by.repository?.visibility === 'PUBLIC' &&
      by.repository.nameWithOwner?.toLowerCase() === ref.repo
    )
      base.closedBy = by.oid;
    return base;
  }
  if (pr.state === 'MERGED') {
    const merged = pr.mergeCommit?.oid ?? null;
    const result = { ...base, stage: 'merged', merged, mergedAt: pr.mergedAt ?? null };
    if (!release?.publishedAt || release.isDraft || release.isPrerelease) return result;
    result.tag = clean(release.tagName);
    const tip = release.tagCommit?.oid;
    if (!fullSha.test(merged) || !fullSha.test(tip)) return { ...result, stage: 'unverified' };
    result.tip = tip;
    if (target.previous?.merged === merged && target.previous.tip === tip && target.previous.compared) {
      return { ...result, stage: target.previous.stage, compared: true };
    }
    const comparison =
      merged === tip
        ? 'identical'
        : await api(
            [`repos/${ref.repo}/compare/${merged}...${tip}?per_page=1`, '--jq', '.status | @json'],
            signal,
          );
    if (!['identical', 'ahead', 'behind', 'diverged'].includes(comparison)) throw new Error('compare');
    return {
      ...result,
      stage: ['identical', 'ahead'].includes(comparison) ? 'released' : 'merged',
      compared: true,
    };
  }
  if (pr.state !== 'OPEN' || !fullSha.test(base.head) || !fullSha.test(pr.baseRefOid))
    throw new Error('changed');
  const commit = pr.commits.nodes.at(-1)?.commit;
  if (commit?.oid !== base.head) throw new Error('changed');
  const repo = pr.headRepository;
  // Both limited and ongoing grants require a confirmed public, authored PR on every read.
  const writable =
    base.publicAccount &&
    repo &&
    repo.nameWithOwner &&
    ['WRITE', 'MAINTAIN', 'ADMIN'].includes(repo.viewerPermission) &&
    repo.defaultBranchRef?.name &&
    pr.headRefName &&
    repo.defaultBranchRef.name !== pr.headRefName &&
    !pr.isDraft;
  // A rename, a different fork with the same name, or a retargeted base must not inherit access.
  let scope = null;
  if (writable && viewer.id && repoId && repo.id && pr.baseRefName) {
    const identity = [viewer.id, viewer.login, repoId, ref.repo, repo.id, repo.nameWithOwner, pr.baseRefName];
    scope = {
      id: createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
      account: viewer.id,
      label: repo.nameWithOwner + ' → ' + ref.repo + ':' + pr.baseRefName,
    };
  }
  const ci = commit.statusCheckRollup?.state ?? 'NONE';
  const active = threads.filter((t) => !t.isResolved && !t.isOutdated);
  const signals = [];
  const changedByOther = (item) => item?.author?.login && item.author.login !== viewer.login;
  // Other readers' comments stay visible without spending the user's agent budget.
  const member = (item) => isTeam(item.authorAssociation);
  for (const thread of active) {
    const last = thread.comments.nodes.at(-1);
    if (changedByOther(last)) {
      const category = member(last) || last.author.__typename === 'Bot' ? 'review' : 'notice';
      signals.push(`${category}:${thread.id}:${last.id}:${last.updatedAt}`);
    }
  }
  for (const review of pr.reviews.nodes) {
    if (!changedByOther(review) || !['CHANGES_REQUESTED', 'COMMENTED'].includes(review.state)) continue;
    if (review.author.__typename !== 'Bot')
      signals.push(`${member(review) ? 'comment' : 'notice'}:${review.id}:${review.updatedAt}`);
  }
  for (const comment of pr.comments.nodes) {
    if (changedByOther(comment) && comment.author.__typename !== 'Bot')
      signals.push(`${member(comment) ? 'comment' : 'notice'}:${comment.id}:${comment.updatedAt}`);
  }
  const requested = pr.reviewDecision === 'CHANGES_REQUESTED';
  if (requested) signals.push('request:changes');
  if (['FAILURE', 'ERROR'].includes(ci)) signals.push(`checks:${base.head}`);
  const conflict = pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY';
  if (conflict) signals.push(`conflict:${base.head}:${pr.baseRefOid}`);
  const behind = pr.mergeStateStatus === 'BEHIND';
  if (behind) signals.push(`behind:${base.head}:${pr.baseRefOid}`);
  let stage = 'waiting';
  if (pr.isDraft) stage = 'draft';
  else if (conflict || requested || active.length || behind || ['FAILURE', 'ERROR'].includes(ci))
    stage = 'action';
  else if (['PENDING', 'EXPECTED'].includes(ci)) stage = 'checking';
  else if (pr.mergeable === 'MERGEABLE' && pr.mergeStateStatus === 'CLEAN' && ci === 'SUCCESS')
    stage = 'ready';
  return {
    ...base,
    stage,
    createdAt: pr.createdAt ?? null,
    scope,
    ci,
    unresolved: active.length,
    requested,
    conflict,
    behind,
    signals,
    target: writable ? `${repo.nameWithOwner}:${pr.headRefName}` : null,
    binding: writable
      ? JSON.stringify([
          pr.id,
          viewer.id,
          viewer.login,
          repo.id,
          repo.nameWithOwner,
          pr.headRefName,
          pr.baseRefName,
        ])
      : null,
  };
}
