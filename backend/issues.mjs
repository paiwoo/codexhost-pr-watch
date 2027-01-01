import { replaceFile } from './replace.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { threadId } from './commands.mjs';
import { buckets, feedback } from './feedback.mjs';
import { createSync } from './issue-sync.mjs';
// One account, one staged read. Only an automatic check can hand verified items to the inbox.
const identity = 'query ContributionViewer { viewer { id login } }';
// Recheck visibility and authorship before sending links from the independent PR snapshot.
const pullScope = `query ContributionPullScope($ids:[ID!]!) {
  viewer { id login } nodes(ids:$ids) { __typename ...on PullRequest {
    id number state viewerDidAuthor repository { nameWithOwner visibility }
  } }
}`;
// REST search returns title and body even when only IDs are needed.
const discover =
  'query ContributionSearch($q:String!, $after:String) { viewer { id login } search(type:ISSUE,query:$q,first:100,after:$after) { issueCount pageInfo { hasNextPage endCursor } nodes { __typename ... on Issue { id } } } }';
const scope =
  'query ContributionScope($id:ID!) { viewer { id login } node(id:$id) { __typename ... on Issue { id viewerDidAuthor state repository { visibility } } } }';
const locate =
  'query ContributionLocate($owner:String!, $name:String!, $number:Int!) { viewer { id login } repository(owner:$owner,name:$name){ visibility nameWithOwner issueOrPullRequest(number:$number){ __typename ...on Issue { id number viewerDidAuthor state repository { visibility nameWithOwner } } } } }';
function inScope(n, id) {
  must(
    n?.__typename === 'Issue' &&
      n.id === id &&
      n.viewerDidAuthor === true &&
      n.repository?.visibility === 'PUBLIC' &&
      ['OPEN', 'CLOSED'].includes(n.state),
  );
}
const history = `query ContributionHistory($id:ID!, $after:String) {
  viewer { id login }
  node(id:$id) { __typename ... on Issue {
    id number title state stateReason(enableDuplicate:true) updatedAt viewerDidAuthor repository { nameWithOwner visibility }
    closedByPullRequestsReferences(first:20, includeClosedPrs:true) {
      totalCount nodes { number state viewerDidAuthor repository { nameWithOwner visibility } }
    }
    timelineItems(first:10, after:$after, itemTypes:[ISSUE_COMMENT,CLOSED_EVENT,REOPENED_EVENT]) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { __typename
        ... on IssueComment { id url body createdAt updatedAt viewerDidAuthor authorAssociation author { login __typename } }
        ... on ClosedEvent { id createdAt actor {login __typename} }
        ... on ReopenedEvent { id createdAt actor {login __typename} }
      }
    }
  } }
}`;
const must = (ok, code = 'incomplete') => {
  if (!ok) throw Error(code);
};
const text = (v) => typeof v === 'string' && v.length > 0;
const date = (v) => text(v) && Number.isFinite(Date.parse(v));
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const repoPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}[/](?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/;
const numberOk = (v) => Number.isSafeInteger(v) && v > 0 && v <= 2147483647;
function issueRef(input) {
  const m =
    typeof input === 'string' &&
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d{0,9})\/?$/i.exec(input.trim());
  must(m && repoPattern.test(m[1]) && numberOk(+m[2]), 'invalidUrl');
  return { repo: m[1].toLowerCase(), number: +m[2] };
}
function refs(connection) {
  const { nodes, totalCount } = connection || {};
  must(Array.isArray(nodes) && Number.isSafeInteger(totalCount));
  must(totalCount <= 20, 'manyLinks');
  must(nodes.length === totalCount);
  const out = new Map();
  for (const p of nodes) {
    must(
      p?.repository?.visibility === 'PUBLIC' &&
        repoPattern.test(p.repository.nameWithOwner) &&
        numberOk(p.number) &&
        ['OPEN', 'CLOSED', 'MERGED'].includes(p.state) &&
        typeof p.viewerDidAuthor === 'boolean',
    );
    const repo = p.repository.nameWithOwner,
      id = repo.toLowerCase() + '#' + p.number;
    must(!out.has(id));
    out.set(id, { repo, number: p.number, state: p.state, mine: p.viewerDidAuthor });
  }
  return [...out.values()].sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
}
function event(n, base) {
  must(text(n?.id) && date(n.createdAt));
  const common = { id: n.id, kind: n.__typename, at: n.createdAt };
  if (n.__typename !== 'IssueComment') {
    must(['ClosedEvent', 'ReopenedEvent'].includes(n.__typename));
    return {
      ...common,
      author: n.actor?.login || 'ghost',
      ...(n.actor?.__typename === 'Bot' ? { bot: true } : {}),
    };
  }
  must(
    n.url?.startsWith(base + '#issuecomment-') &&
      /^[0-9]+$/.test(n.url.slice(base.length + 14)) &&
      date(n.updatedAt) &&
      typeof n.body === 'string' &&
      typeof n.viewerDidAuthor === 'boolean',
  );
  return {
    ...common,
    author: n.author?.login || 'ghost',
    bot: n.author?.__typename === 'Bot' || /\[bot\]$/i.test(n.author?.login || ''),
    ...(n.author?.login && !['User', 'Bot'].includes(n.author.__typename) ? { nonUser: true } : {}),
    role: n.authorAssociation ?? null,
    mine: n.viewerDidAuthor,
    url: n.url,
    updated: n.updatedAt,
    excerpt: n.body.slice(0, 600),
    truncated: n.body.length > 600,
    digest: hash(n.body),
  };
}
function merge(current, old, events) {
  const before = new Map(old?.events.map((e) => [e.id, e]));
  const seen = new Set();
  const items = events.map((e) => {
    seen.add(e.id);
    const prev = before.get(e.id);
    return {
      ...e,
      thread: prev?.thread || '',
      edited:
        !!prev?.edited ||
        (e.updated !== undefined && (e.updated !== e.at || (!!prev && prev.digest !== e.digest))),
    };
  });
  for (const e of before.values()) if (!seen.has(e.id)) items.push({ ...e, missing: true });
  const version = hash([current, items.map(({ thread, ...e }) => e)]);
  return {
    ...current,
    events: items,
    version,
    reviewed: old?.version === version && old.reviewed === true,
    thread: old?.thread || '',
  };
}
export function createIssues(folder, read, runtime = {}) {
  const now = runtime.now || Date.now;
  const inbox = runtime.inbox;
  const file = join(folder, 'issues-v1.json');
  let state = { rows: [], revision: 0 },
    broken = false,
    job,
    busy = false,
    stopped = false;
  try {
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      must(text(saved.account) && Number.isSafeInteger(saved.revision) && Array.isArray(saved.rows));
      for (const r of saved.rows) {
        must(
          text(r.id) &&
            Array.isArray(r.events) &&
            repoPattern.test(r.repo) &&
            numberOk(r.number) &&
            r.url === 'https://github.com/' + r.repo + '/issues/' + r.number,
        );
        if (r.pulls)
          must(
            Array.isArray(r.pulls) &&
              r.pulls.length <= 20 &&
              r.pulls.every(
                (p) =>
                  repoPattern.test(p.repo) &&
                  numberOk(p.number) &&
                  typeof p.mine === 'boolean' &&
                  ['OPEN', 'MERGED', 'CLOSED'].includes(p.state),
              ),
          );
        if (r.thread) threadId(r.thread);
        for (const e of r.events) {
          must(
            text(e.id) &&
              (!e.url ||
                /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*#issuecomment-\d+$/i.test(e.url)),
          );
          if (e.thread) threadId(e.thread);
        }
      }
      state = saved;
    }
  } catch {
    broken = true;
  }
  const sync = createSync(
    folder,
    {
      account: () => (broken ? null : state.account),
      inboxDue: () => inbox?.next(state.account),
      run: background,
      cancel: () => {
        if (job?.auto) job.controller.abort();
      },
      occupied: () => busy || (job && now() - job.touched < 90_000),
    },
    runtime,
  );
  function save(next, changed = true) {
    must(!broken && !stopped, 'storage');
    next.revision = state.revision + Number(changed);
    try {
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      replaceFile(file + '.tmp', file);
    } catch {
      throw Error('storage');
    }
    state = next;
  }
  const summaries = new WeakMap();
  function describe(r) {
    if (!summaries.has(r)) summaries.set(r, feedback(r));
    return summaries.get(r);
  }
  function status() {
    return {
      revision: state.revision,
      auto: sync.view(),
      inbox: inbox?.view() ?? null,
      checked: state.checked ?? null,
    };
  }
  function view(p) {
    const filter = buckets.includes(p.filter) ? p.filter : 'all';
    const counts = Object.fromEntries(buckets.map((k) => [k, 0]));
    counts.all = state.rows.length;
    const filtered = state.rows.filter((r) => {
      const { filters } = describe(r);
      for (const k of buckets) if (filters[k]) counts[k]++;
      return filter === 'all' || filters[filter];
    });
    const lastPage = Math.max(0, Math.floor((filtered.length - 1) / 12) * 12);
    const start = Number.isSafeInteger(p.start) && p.start > 0 ? Math.min(p.start, lastPage) : 0;
    const offset = Number.isSafeInteger(p.offset) && p.offset > 0 ? p.offset : 0;
    const rows = filtered.slice(start, start + 12).map((row) => {
      const { events, version, ...r } = row;
      return {
        ...r,
        feedback: describe(row),
        count: events.length,
        events: p.id === r.id ? events.slice(offset, offset + 12) : [],
      };
    });
    return {
      rows,
      total: filtered.length,
      counts,
      filter,
      start,
      login: state.login ?? null,
      ...status(),
    };
  }
  function viewer(j, v) {
    must(
      text(v?.id) && text(v.login) && /^[a-zA-Z0-9_-]+$/.test(v.login),
      j.continuous ? 'accountChanged' : 'incomplete',
    );
    must(
      (j.account || state.account || v.id) === v.id &&
        (!j.login || j.login === v.login) &&
        (!j.continuous || state.login === v.login),
      'accountChanged',
    );
    j.account = v.id;
    j.login = v.login;
  }
  function advance(j) {
    j.events.clear();
    j.cursors.clear();
    j.cursor = j.signature = null;
    j.index++;
  }
  async function step(j) {
    const signal = AbortSignal.any([j.controller.signal, AbortSignal.timeout(7500)]);
    async function api(args) {
      must(!stopped && !signal.aborted && job === j, 'stale');
      const res = await read(args, signal);
      must(!stopped && !signal.aborted && job === j, 'stale');
      return res;
    }
    async function gql(query, ...fields) {
      const res = await api(['graphql', '-f', 'query=' + query, ...fields]);
      if (res?.errors?.some((e) => e.type === 'RATE_LIMITED')) throw Error('limit');
      if (!j.continuous) must(!res?.errors?.length);
      // Check identity before classifying a partial response as an item-local failure.
      viewer(j, res?.data?.viewer);
      if (res.errors?.length) {
        must(query === pullScope);
        // Only a failure explicitly attributed to a node can be isolated from its neighbours.
        for (const { path } of res.errors) {
          const i = path?.[1];
          must(path?.[0] === 'nodes' && Number.isInteger(i) && j.batch[i]);
          j.skipped.push(j.batch[i].url);
          j.problem = 'incomplete';
        }
      }
      return res.data;
    }
    if (!j.account) await gql(identity);
    else if (j.include && !j.extra) {
      const [owner, name] = j.include.repo.split('/');
      const { repository } = await gql(
        locate,
        '-f',
        'owner=' + owner,
        '-f',
        'name=' + name,
        '-F',
        'number=' + j.include.number,
      );
      const node = repository?.issueOrPullRequest;
      must(
        repository?.visibility === 'PUBLIC' &&
          repository.nameWithOwner?.toLowerCase() === j.include.repo &&
          text(node?.id) &&
          node.number === j.include.number &&
          node.repository?.nameWithOwner === repository.nameWithOwner,
        'notOwned',
      );
      inScope(node, node.id);
      j.extra = node.id;
    } else if (!j.discovered) {
      const q = 'is:issue is:public is:open author:' + j.login;
      const { search } = await gql(
        discover,
        '-f',
        'q=' + q,
        ...(j.searchAfter ? ['-f', 'after=' + j.searchAfter] : []),
      );
      const { nodes, issueCount: count, pageInfo } = search || {};
      must(
        Number.isSafeInteger(count) &&
          count >= 0 &&
          Array.isArray(nodes) &&
          typeof pageInfo?.hasNextPage === 'boolean',
      );
      must(count <= 1000, 'large');
      j.count ??= count;
      must(count === j.count && nodes.length === Math.min(100, count - j.found.size));
      for (const item of nodes) {
        must(item?.__typename === 'Issue' && text(item.id) && !j.found.has(item.id));
        j.found.add(item.id);
      }
      must(pageInfo.hasNextPage === j.found.size < count);
      if (pageInfo.hasNextPage) {
        must(text(pageInfo.endCursor) && !j.cursors.has(pageInfo.endCursor));
        j.cursors.add(pageInfo.endCursor);
        j.searchAfter = pageInfo.endCursor;
      } else {
        j.cursors.clear();
        j.discovered = true;
        j.ids = [...new Set([...j.old.keys(), ...j.found, ...(j.extra ? [j.extra] : [])])];
        if (j.auto) must(j.ids.length <= 120, 'budget');
      }
    } else if (j.index < j.ids.length) {
      const id = j.ids[j.index];
      const { node: check } = await gql(scope, '-f', 'id=' + id);
      inScope(check, id);
      if (check.state === 'CLOSED' && !j.old.has(id) && id !== j.extra && !j.cursor) {
        j.index++;
      } else {
        const { node: n } = await gql(
          history,
          '-f',
          'id=' + id,
          ...(j.cursor ? ['-f', 'after=' + j.cursor] : []),
        );
        inScope(n, id);
        must(
          n.state === check.state &&
            repoPattern.test(n.repository.nameWithOwner) &&
            numberOk(n.number) &&
            text(n.title) &&
            Object.hasOwn(n, 'stateReason') &&
            (n.stateReason === null || text(n.stateReason)) &&
            date(n.updatedAt),
        );
        if (id === j.extra)
          must(n.number === j.include.number && n.repository.nameWithOwner.toLowerCase() === j.include.repo);
        const pulls = refs(n.closedByPullRequestsReferences);
        const repo = n.repository.nameWithOwner,
          url = 'https://github.com/' + repo + '/issues/' + n.number;
        const current = {
          id,
          repo,
          url,
          number: n.number,
          title: n.title,
          state: n.state,
          updated: n.updatedAt,
          ...(n.stateReason ? { stateReason: n.stateReason } : {}),
          ...(pulls.length ? { pulls } : {}),
        };
        const { nodes, totalCount, pageInfo } = n.timelineItems || {};
        must(
          Array.isArray(nodes) &&
            Number.isSafeInteger(totalCount) &&
            totalCount >= 0 &&
            typeof pageInfo?.hasNextPage === 'boolean',
        );
        const signature = hash([current, totalCount]);
        j.signature ??= signature;
        must(j.signature === signature);
        for (const node of nodes) {
          const e = event(node, url);
          const prev = j.events.get(e.id);
          must(!prev || hash(prev) === hash(e));
          j.events.set(e.id, e);
        }
        if (pageInfo.hasNextPage) {
          must(
            nodes.length &&
              text(pageInfo.endCursor) &&
              !j.cursors.has(pageInfo.endCursor) &&
              j.events.size < totalCount,
          );
          j.cursors.add(pageInfo.endCursor);
          j.cursor = pageInfo.endCursor;
        } else {
          must(j.events.size === totalCount);
          if (n.state === 'OPEN' || j.old.has(id) || id === j.extra)
            j.rows.push(merge(current, j.old.get(id), [...j.events.values()]));
          advance(j);
        }
      }
    } else {
      if (!j.candidates) {
        const pulls = j.check ? inbox.candidates(state, runtime.pullView?.() || []) : [];
        j.candidates = j.continuous ? pulls.filter((p) => text(p.node)) : pulls;
        if (!j.continuous) must(pulls.length <= 20 && pulls.every((c) => text(c.node)));
      }
      if (j.candidates.length && inbox?.view().enabled) {
        const candidates = (j.batch = j.candidates.splice(0, 20));
        const { nodes } = await gql(pullScope, ...candidates.flatMap((p) => ['-f', 'ids[]=' + p.node]));
        must(Array.isArray(nodes) && nodes.length === candidates.length);
        for (const [i, p] of candidates.entries()) {
          const n = nodes[i];
          if (
            !j.skipped.includes(p.url) &&
            n?.__typename === 'PullRequest' &&
            n.id === p.node &&
            (!j.continuous || n.state === 'OPEN') &&
            n.viewerDidAuthor === true &&
            n.repository?.visibility === 'PUBLIC' &&
            repoPattern.test(n.repository.nameWithOwner) &&
            numberOk(n.number) &&
            p.url === 'https://github.com/' + n.repository.nameWithOwner.toLowerCase() + '/pull/' + n.number
          )
            j.allowedPulls.set(p.node, p.url);
        }
        if (j.candidates.length) return { token: j.token, pages: ++j.pages };
      } else await gql(identity);
      // Preserve the last good local row for a failed item, never its eligibility to notify.
      const verified = j.rows;
      if (j.held.length) j.rows = [...verified, ...j.held];
      j.rows.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
      must(job === j && !j.controller.signal.aborted && state.revision === j.revision, 'stale');
      const changed =
        !j.auto ||
        state.login !== j.login ||
        j.rows.length !== state.rows.length ||
        j.rows.some((r, i) => state.rows[i]?.id !== r.id || state.rows[i].version !== r.version);
      const checked = j.problem ? state.checked : now();
      save({ account: j.account, login: j.login, checked, rows: j.rows }, changed);
      job = null;
      if (j.auto) {
        if (j.check && inbox.view().enabled && sync.view().enabled)
          await inbox.deliver(
            { ...state, rows: verified },
            (runtime.pullView?.() || []).filter(
              (p) => j.allowedPulls.has(p.node) && j.allowedPulls.get(p.node) === p.url,
            ),
            j.check,
            j.skipped,
          );
        return { problem: j.problem };
      }
      sync.manual(null);
      const start = j.extra ? Math.floor(j.rows.findIndex((r) => r.id === j.extra) / 12) * 12 : 0;
      return { ...view({ start, id: j.extra }), included: j.extra || null };
    }
    j.touched = now();
    return { token: j.token, done: j.index, total: j.ids?.length ?? null, pages: ++j.pages };
  }
  function begin(auto, include) {
    const check = auto && inbox?.beginCheck(state.account);
    return {
      auto,
      check,
      continuous: check?.persistent,
      skipped: [],
      held: [],
      allowedPulls: new Map(),
      include,
      revision: state.revision,
      controller: new AbortController(),
      touched: now(),
      token: randomUUID(),
      searchAfter: null,
      pages: 0,
      index: 0,
      found: new Set(),
      old: new Map(state.rows.map((r) => [r.id, r])),
      events: new Map(),
      cursors: new Set(),
      rows: [],
    };
  }
  function problemOf(e) {
    return [
      'stale',
      'limit',
      'login',
      'noGh',
      'storage',
      'accountChanged',
      'thread',
      'large',
      'invalid',
      'incomplete',
      'budget',
      'invalidUrl',
      'notOwned',
      'manyLinks',
      'checking',
    ].includes(e?.message)
      ? e.message
      : 'github';
  }
  async function background() {
    must(!stopped && !broken && !busy && state.account, 'storage');
    const j = (job = begin(true));
    const deadline = now() + 12 * 60_000;
    busy = true;
    try {
      while (job === j && !stopped && !j.controller.signal.aborted) {
        must(j.pages < 160 && now() < deadline, 'budget');
        const id = j.ids?.[j.index];
        try {
          const result = await step(j);
          if (!result.token) return result;
        } catch (err) {
          // Keep manual and three-batch reads atomic. Global failures (including identity and
          // rate limits) still abort the entire run and use the existing sync backoff.
          if (!j.continuous || !id || !['incomplete', 'manyLinks', 'notFound', 'github'].includes(err?.message))
            throw err;
          const old = j.old.get(id);
          if (old) {
            j.held.push(old);
            j.skipped.push(old.url);
          }
          j.problem = problemOf(err);
          advance(j);
          j.pages++;
        }
      }
      return { problem: 'stale' };
    } catch (e) {
      return { problem: problemOf(e) };
    } finally {
      if (job === j) job = null;
      busy = false;
    }
  }
  async function handle(action, p = {}) {
    try {
      must(!broken && !stopped, 'storage');
      if (action === 'issuesList') return view(p);
      if (action === 'issuesStatus') return status();
      if (action === 'inboxRetry') {
        const auto = sync.view();
        must(inbox && auto.enabled && auto.next != null && !busy, 'stale');
        inbox.retry(p, state);
        sync.reschedule();
        return view(p);
      }
      if (action === 'inbox') {
        must(inbox, 'invalid');
        if (p.enabled !== false) {
          const auto = sync.view();
          must(
            auto.enabled &&
              !auto.problem &&
              auto.revision === p.autoRevision &&
              !busy &&
              p.revision === state.revision &&
              p.login === state.login,
            'stale',
          );
        }
        inbox.set(p, state);
        sync.reschedule();
        return view(p);
      }
      if (action === 'issuesAuto') {
        // A stop must work during a background read, even from a page showing older rows.
        if (p.enabled !== false) {
          must(state.account && state.login, 'invalid');
          must(!busy && p.revision === state.revision && p.login === state.login, 'stale');
        }
        const prior = inbox?.view();
        if (prior?.enabled) {
          must(p.enabled === false && p.autoRevision === sync.view().revision, 'stale');
          inbox.set({ enabled: false, pushRevision: prior.revision }, state);
        }
        sync.set(p);
        return view(p);
      }
      must(!job?.auto, 'checking');
      must(!busy && p.revision === state.revision, 'stale');
      if (action === 'issuesRefresh') {
        if (!p.token) job = begin(false, p.include ? issueRef(p.include) : null);
        must(job && (!p.token || p.token === job.token), 'stale');
        busy = true;
        try {
          return await step(job);
        } catch (err) {
          job = null;
          if (!['invalidUrl', 'notOwned', 'stale'].includes(problemOf(err))) sync.manual(problemOf(err));
          throw err;
        } finally {
          busy = false;
        }
      }
      must(action === 'issuesMark' || action === 'issuesBind', 'invalid');
      const row = state.rows.find((r) => r.id === p.id);
      must(row, 'stale');
      const changed = { ...row };
      if (action === 'issuesMark') {
        must(typeof p.reviewed === 'boolean', 'invalid');
        changed.reviewed = p.reviewed;
      } else {
        const thread = p.thread === '' ? '' : threadId(p.thread);
        if (p.event) {
          must(
            row.events.some((e) => e.id === p.event && e.mine),
            'invalid',
          );
          changed.events = row.events.map((e) => (e.id === p.event ? { ...e, thread } : e));
        } else changed.thread = thread;
      }
      job = null;
      save({ ...state, rows: state.rows.map((r) => (r === row ? changed : r)) });
      if (action === 'issuesMark' && changed.reviewed && inbox) {
        inbox.reviewed(state, changed);
        sync.reschedule();
      }
      return view(p);
    } catch (e) {
      return { problem: problemOf(e) };
    }
  }
  return {
    handle,
    reschedule: sync.reschedule,
    stop() {
      stopped = true;
      inbox?.stop();
      sync.stop();
      job?.controller.abort();
      job = null;
    },
  };
}
