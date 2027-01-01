import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { parsePull, inspectPull } from '../backend/github.mjs';
import { createTracker } from '../backend/index.mjs';
import { threadId } from '../backend/commands.mjs';

const key = 'sample/atlas#43';
const thread = '00000000-0000-4000-8000-000000000001';
const head = 'b'.repeat(40);
const oid = 'a'.repeat(40);
const merge = 'c'.repeat(40);
const reviewer = { login: 'reviewer', __typename: 'User' };
function commit(status = 'SUCCESS', sha = head) {
  return { nodes: [{ commit: { oid: sha, statusCheckRollup: { state: status } } }] };
}
function pull(overrides = {}) {
  const pr = {
    __typename: 'PullRequest',
    id: 'p43',
    number: 43,
    title: 'Untrusted <script>title</script>',
    state: 'OPEN',
    headRefName: 'my-changes',
    headRefOid: head,
    baseRefOid: oid,
    viewerDidAuthor: true,
    isDraft: false,
    headRepository: {
      nameWithOwner: 'owner/atlas',
      viewerPermission: 'WRITE',
      defaultBranchRef: { name: 'main' },
    },
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    comments: { nodes: [] },
    reviews: { nodes: [] },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
    commits: commit(),
    ...overrides,
  };
  return {
    data: { viewer: { id: 'U', login: 'owner' }, repository: { nameWithOwner: 'Sample/Atlas', visibility: 'PUBLIC', pullRequest: pr } },
  };
}
async function fixture(t, changes = {}) {
  const parent = realpathSync(tmpdir());
  const dataDir = mkdtempSync(join(parent, 'prwatch-test-'));
  const f = { now: 100000000, snapshot: pull(changes), submitted: [], deliver: 'started', calls: 0 };
  const commands = {
    github: async () => {
      f.calls++;
      if (f.offline) throw Error('github');
      return f.snapshot;
    },
    notify: async (id, text) => {
      f.submitted.push({ id, text });
      if (f.deliver === 'lost') throw Error('reply lost');
      return f.deliver;
    },
  };
  const start = () => createTracker({ dataDir }, commands, () => f.now);
  let tracker = start();
  t.after(() => {
    tracker.stop();
    const dir = realpathSync(dataDir);
    assert.equal(dirname(dir), parent);
    assert.match(basename(dir), /^prwatch-test-[a-z0-9]{6}$/i);
    rmSync(dir, { recursive: true, force: true });
  });
  f.row = () => tracker.view().rows[0];
  f.act = (action, input = {}) => tracker.mutate(action, { key, ...input });
  f.link = async (mode = 'fix') => {
    f.act('link', { head: f.row().head, target: f.row().target, thread, mode, confirm: true });
    await setImmediate();
  };
  f.tick = async (minutes = 15) => {
    f.now += minutes * 60000;
    tracker.tick();
    await setImmediate();
  };
  f.restart = async () => {
    tracker.stop();
    tracker = start();
    await setImmediate();
  };
  f.raw = () => readFileSync(join(dataDir, 'pulls-v1.json'), 'utf8');
  f.restore = (rows) => writeFileSync(join(dataDir, 'pulls-v1.json'), JSON.stringify(rows));
  f.act('add', { url: key });
  await setImmediate();
  return f;
}

test('accept only a canonical GitHub PR and local recipient', () => {
  for (const url of [
    'sample/atlas#43',
    'https://github.com/Sample/Atlas/pull/43/files#discussion_r9',
    'https://github.com/sample/atlas/pull/43?tab=checks',
  ])
    assert.equal(parsePull(url).key, key);
  for (const url of [
    'https://github.com/fake/atlas/issues/43',
    'https://gitlab.com/sample/atlas/pull/43',
    'https://github.com.evil.org/x/y/pull/1',
    'https://github.com/sample/../pull/43',
    '-Fattack/foo#1',
    'a/b#0',
    'a/b#42 && hi',
  ])
    assert.throws(() => parsePull(url), /invalid/);
  for (const s of [thread, 'codex://threads/' + thread, `thread://${thread}?hostId=local`])
    assert.equal(threadId(s), thread);
  for (const s of ['thread://' + thread + '?hostId=remote-ssh:foo', thread + ' --other', '--version', ''])
    assert.throws(() => threadId(s));
});

test('read closed history when the repository has disabled PRs and reject issue numbers', async () => {
  const api = async (args) => {
    const doc = args.find((arg) => arg.startsWith('query='));
    if (!doc?.includes('issueOrPullRequest('))
      throw new Error('Pull requests are disabled for this repository.');
    return pull({ state: 'CLOSED', viewerDidAuthor: true });
  };
  const history = await inspectPull({ key }, api);
  assert.equal(history.stage, 'closed');
  assert.deepEqual(history.signals, []);
  assert.ok(!history.binding);
  await assert.rejects(
    inspectPull({ key }, async () => pull({ __typename: 'Issue' })),
    /notFound/,
  );
});

test('read only by default, bind to observed head, deduplicate the same failure after restart', async (t) => {
  const f = await fixture(t, { commits: commit('FAILURE') });
  assert.equal(f.row().stage, 'action');
  assert.equal(f.submitted.length, 0);
  assert.equal(f.row().target, 'owner/atlas:my-changes');
  assert.throws(
    () => f.act('link', { thread, head, target: 'owner/atlas:other', mode: 'fix', confirm: true }),
    /access/,
  );
  const target = f.row().target;
  assert.throws(() => f.act('link', { thread, target, head: oid, mode: 'fix', confirm: true }), /access/);
  assert.throws(() => f.act('link', { thread, target, head, mode: 'fix' }), /access/);
  assert.throws(() => f.act('add', { url: 'Sample/ATLAS#43' }), /duplicate/);
  await f.link();
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0].id, thread);
  assert.match(f.submitted[0].text, /普通推送/);
  assert.doesNotMatch(f.submitted[0].text, /Untrusted/);
  await f.restart();
  await f.tick();
  assert.equal(f.submitted.length, 1);
  f.snapshot = pull({ commits: commit('PENDING') });
  await f.tick();
  f.snapshot = pull({ commits: commit('FAILURE') });
  await f.tick();
  assert.equal(f.submitted.length, 1);
  f.snapshot = pull({ headRefOid: oid, commits: commit('FAILURE', oid) });
  await f.tick();
  assert.equal(f.submitted.length, 2);
  assert.ok(f.submitted[1].text.includes(oid));
  f.act('pause');
  const count = f.calls;
  await f.tick();
  assert.equal(f.calls, count);
  f.act('resume');
  await setImmediate();
  assert.equal(f.row().linked, null);
});

const firstComment = { id: 'c1', updatedAt: 1, authorAssociation: 'COLLABORATOR', author: reviewer };

test('first check keeps existing maintainer feedback pending and coalesces it with an inline review', async (t) => {
  const f = await fixture(t, {
    comments: { nodes: [firstComment] },
    reviewThreads: {
      nodes: [{ id: 'r1', comments: { nodes: [firstComment] } }],
      pageInfo: { hasNextPage: false },
    },
  });
  assert.equal(f.row().news, true);
  assert.equal(f.submitted.length, 0);
  await f.restart();
  await f.link();
  assert.deepEqual(f.row().causes, ['review', 'comment']);
  await f.restart();
  await f.tick();
  assert.equal(f.submitted.length, 1);
  assert.equal(f.row().linked.left, 2);
});

test('restore only untouched v0.2.0 first comments without replaying acknowledged feedback', async (t) => {
  const f = await fixture(t, { comments: { nodes: [firstComment] } });
  const [old] = JSON.parse(f.raw());
  delete old.news;
  old.handled = [...old.previous.signals];
  f.restore([old]);
  await f.restart();
  assert.equal(f.row().news, true);
  assert.equal(f.submitted.length, 0);
  f.act('seen');
  await f.restart();
  assert.equal(f.row().news, false);
  await f.link();
  assert.equal(f.submitted.length, 0);
  f.snapshot.data.repository.pullRequest.comments.nodes[0] = { ...firstComment, updatedAt: 2 };
  await f.tick();
  assert.equal(f.submitted.length, 1);
});

test('late human feedback after green, mailbox delivery, discussion edits and three-turn limit', async (t) => {
  const f = await fixture(t);
  await f.link('diagnose');
  assert.equal(f.row().stage, 'ready');
  assert.equal(f.submitted.length, 0);
  f.deliver = 'mailbox';
  const pr = f.snapshot.data.repository.pullRequest;
  pr.comments.nodes.push(
    { id: 'own', updatedAt: 1, author: { login: 'owner' } },
    { id: 'bot', updatedAt: 1, author: { login: 'bot', __typename: 'Bot' } },
  );
  await f.tick();
  assert.equal(f.submitted.length, 0);
  pr.comments.nodes.push({ id: 'outsider', updatedAt: 1, authorAssociation: 'NONE', author: reviewer });
  await f.tick();
  assert.equal(f.row().news, true);
  assert.equal(f.submitted.length, 0);
  f.act('seen');
  pr.comments.nodes.push({
    id: 'c1',
    updatedAt: 1,
    authorAssociation: 'MEMBER',
    author: reviewer,
    body: 'private commentary',
  });
  await f.tick();
  assert.equal(f.row().delivery, 'mailbox');
  assert.equal(f.row().news, true);
  assert.match(f.submitted[0].text, /只读诊断/);
  assert.doesNotMatch(f.raw() + f.submitted[0].text, /private commentary/);
  f.act('seen');
  await f.tick();
  assert.equal(f.submitted.length, 1);
  const reply = { id: 'c2', updatedAt: 1, authorAssociation: 'COLLABORATOR', author: reviewer };
  pr.reviewThreads.nodes.push({ id: 'r1', comments: { nodes: [reply] } });
  await f.tick();
  assert.equal(f.submitted.length, 2);
  reply.updatedAt++;
  await f.tick();
  assert.equal(f.submitted.length, 3);
  assert.equal(f.row().linked, null);
  assert.equal(f.row().exhausted, true);
  reply.updatedAt++;
  await f.tick();
  assert.equal(f.submitted.length, 3);
});

test('reject unauthorized, draft and default-branch targets, revoke on branch movement', async (t) => {
  for (const change of [
    { viewerDidAuthor: false },
    { isDraft: true },
    { headRefName: 'main' },
    { headRepository: null },
  ])
    assert.equal((await inspectPull({ key }, async () => pull(change))).binding, null);
  const f = await fixture(t);
  await f.link();
  f.snapshot = pull({ headRefName: 'changed', mergeable: 'CONFLICTING' });
  await f.tick();
  assert.equal(f.row().delivery, 'access');
  assert.equal(f.row().linked, null);
  assert.equal(f.submitted.length, 0);
});

test('stop repairs after merge and check the ancestry of the latest stable release', async (t) => {
  const f = await fixture(t);
  await f.link();
  f.snapshot = pull({ state: 'MERGED', mergeCommit: { oid: merge } });
  await f.tick();
  assert.equal(f.row().stage, 'merged');
  assert.equal(f.row().linked, null);
  const remote = f.snapshot.data.repository;
  remote.latestRelease = { publishedAt: 'now', tagName: 'v2', tagCommit: { oid }, isPrerelease: true };
  let compares = 0;
  let status = 'behind';
  const api = async (args) => {
    if (args[0] === 'graphql') return f.snapshot;
    compares++;
    assert.ok(args[0].includes(merge + '...' + remote.latestRelease.tagCommit.oid));
    return status;
  };
  assert.equal((await inspectPull({ key }, api)).stage, 'merged');
  assert.equal(compares, 0);
  remote.latestRelease.isPrerelease = false;
  const previous = await inspectPull({ key }, api);
  assert.equal(previous.stage, 'merged');
  assert.equal(compares, 1);
  await inspectPull({ key, previous }, api);
  assert.equal(compares, 1);
  remote.latestRelease.tagCommit.oid = head;
  status = 'ahead';
  assert.equal((await inspectPull({ key, previous }, api)).stage, 'released');
  assert.equal(compares, 2);
  f.snapshot = pull({ state: 'CLOSED' });
  await f.tick(61);
  const count = f.calls;
  await f.tick(60);
  assert.equal(f.row().done, true);
  assert.equal(f.calls, count);
});

test('coalesce conflict and CI, hold off ambiguous deliveries even across a restart', async (t) => {
  const f = await fixture(t, { commits: commit('FAILURE'), mergeStateStatus: 'DIRTY' });
  f.deliver = 'lost';
  await f.link();
  assert.equal(f.row().delivery, 'uncertain');
  assert.equal(f.row().linked, null);
  assert.match(f.submitted[0].text, /CI 失败/);
  assert.match(f.submitted[0].text, /冲突/);
  await f.restart();
  await f.tick(90);
  assert.equal(f.submitted.length, 1);
});

test('reject mixed-head pagination; offline results cannot trigger actions', async (t) => {
  const first = pull();
  first.data.repository.pullRequest.reviewThreads.pageInfo = { hasNextPage: true, endCursor: 'next' };
  await assert.rejects(
    inspectPull({ key }, async (args) => (args.includes('after=next') ? pull({ headRefOid: oid }) : first)),
    /changed/,
  );
  const f = await fixture(t);
  await f.link();
  f.offline = true;
  await f.tick();
  assert.equal(f.row().error, 'github');
  assert.equal(f.submitted.length, 0);
  f.offline = false;
  f.snapshot = pull({ reviewDecision: 'CHANGES_REQUESTED' });
  await f.tick();
  assert.equal(f.row().stage, 'action');
  assert.equal(f.submitted.length, 1);
});

test('pause or delete cancels an outstanding query before it can dispatch', async (t) => {
  const f = await fixture(t);
  await f.link();
  let finish;
  f.snapshot = new Promise((resolve) => {
    finish = resolve;
  });
  await f.tick();
  assert.equal(f.row().checking, true);
  f.act('pause');
  finish(pull({ commits: commit('FAILURE') }));
  await setImmediate();
  assert.equal(f.submitted.length, 0);
  assert.equal(f.row().paused, true);
  f.act('remove');
  await f.restart();
  assert.equal(f.row(), undefined);
});
