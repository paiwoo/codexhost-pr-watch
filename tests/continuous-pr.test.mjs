import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createBudget } from '../backend/budget.mjs';
import { createInbox } from '../backend/inbox.mjs';
import { createTracker } from '../backend/index.mjs';

const minute = 60_000;
const thread = '00000000-0000-4000-8000-000000000001';
const repo = 'sample/atlas';
const key = (n) => repo + '#' + n;
const head = 'a'.repeat(40);
const viewer = { id: 'U', login: 'author' };
function snapshot(number, createdAt) {
  return {
    data: {
      viewer: { ...viewer },
      repository: {
        id: 'R',
        nameWithOwner: repo,
        visibility: 'PUBLIC',
        pullRequest: {
          __typename: 'PullRequest',
          id: 'P' + number,
          number,
          state: 'OPEN',
          createdAt,
          headRefName: 'topic',
          headRefOid: head,
          baseRefName: 'main',
          baseRefOid: 'b'.repeat(40),
          viewerDidAuthor: true,
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          headRepository: {
            id: 'fork',
            nameWithOwner: 'author/atlas',
            viewerPermission: 'WRITE',
            defaultBranchRef: { name: 'main' },
          },
          comments: { nodes: [] },
          reviews: { nodes: [] },
          reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
          commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'SUCCESS' } } }] },
        },
      },
    },
  };
}

function setup(t) {
  const parent = realpathSync(tmpdir());
  const dataDir = mkdtempSync(join(parent, 'continuous-pr-'));
  const file = join(dataDir, 'pulls-v1.json');
  const snapshots = new Map();
  const f = {
    dataDir,
    file,
    now: new Date(2027, 0, 1, 10).getTime(),
    sent: [],
    reads: [],
    search: [],
    raw: () => JSON.parse(readFileSync(file, 'utf8')),
    row: (n) => f.tracker.view().rows.find((r) => r.key === key(n)),
    data(n) {
      if (!snapshots.has(n)) snapshots.set(n, snapshot(n, new Date(f.now).toISOString()));
      return snapshots.get(n).data;
    },
    pr: (n) => f.data(n).repository.pullRequest,
    comment(n, id) {
      f.pr(n).comments.nodes.push({
        id: 'C' + id,
        updatedAt: new Date(f.now).toISOString(),
        authorAssociation: 'MEMBER',
        author: { login: 'reviewer', __typename: 'User' },
        url: 'https://github.com/' + repo + '/pull/' + n + '#issuecomment-' + id,
        body: 'untrusted message',
      });
    },
    act: (action, n, params = {}) => f.tracker.mutate(action, { key: key(n), ...params }),
    async add(n) {
      f.act('add', n, { url: key(n) });
      await setImmediate();
    },
    grant(n) {
      const { head, target, scope } = f.row(n);
      return { head, target, scope: scope?.id, thread, mode: 'diagnose', confirm: true };
    },
    async link(n, params = { persistent: true }) {
      f.act('link', n, { ...f.grant(n), ...params });
      await setImmediate();
    },
    async refresh(n) {
      f.act('refresh', n);
      await setImmediate();
    },
    async tick(minutes) {
      f.now += minutes * minute;
      f.tracker.tick();
      await setImmediate();
    },
    async restart() {
      f.tracker.stop();
      start();
      await setImmediate();
    },
    limit: (limit) => f.budget.set({ limit, revision: f.budget.view().revision, confirm: true }),
  };
  const commands = {
    async github(args, signal) {
      if (args[2].includes('search(')) {
        const nodes = f.search.map((n) => {
          const { id, number, state, createdAt, viewerDidAuthor } = f.pr(n);
          const repository = { nameWithOwner: repo, visibility: f.data(n).repository.visibility };
          return { __typename: 'PullRequest', id, number, state, createdAt, viewerDidAuthor, repository };
        });
        return { data: { viewer, search: { nodes, pageInfo: { hasNextPage: false } } } };
      }
      const n = Number(args.find((s) => s.startsWith('number=')).slice(7));
      f.reads.push(n);
      const result = structuredClone({ data: f.data(n) });
      await f.beforeRead?.(n, signal);
      return result;
    },
    async notify(id, text, signal) {
      f.sent.push({ id, text, signal });
      return f.reply ? f.reply(text) : 'mailbox';
    },
  };
  function start() {
    const clock = () => f.now;
    f.budget = createBudget(dataDir, clock);
    f.tracker = createTracker({ dataDir }, commands, clock, f.budget);
  }
  start();
  t.after(() => {
    f.tracker.stop();
    const dir = realpathSync(dataDir);
    assert.equal(dirname(dir), parent);
    assert.match(basename(dir), /^continuous-pr-[a-z0-9]{6}$/i);
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}

test('19 records leave 4 active watches. Overflow resumes after archival and a reopened PR needs a slot', async (t) => {
  const f = setup(t);
  for (let n = 1; n <= 19; n++) {
    if (n <= 13) f.pr(n).state = 'CLOSED';
    else if (n <= 17) {
      Object.assign(f.pr(n), { state: 'MERGED', mergeCommit: { oid: head } });
      if (n !== 16)
        f.data(n).repository.latestRelease = {
          publishedAt: 'now',
          tagCommit: { oid: n === 17 ? null : head },
        };
    }
    await f.add(n);
  }
  f.act('pause', 18);
  const active = () => f.tracker.view().rows.filter((r) => !r.done);
  assert.equal(f.tracker.view().rows.length, 19);
  assert.deepEqual(
    active().map((r) => r.stage),
    ['ready', 'ready', 'unverified', 'merged'],
  );
  f.tracker.mutate('discovery', { enabled: true });
  await setImmediate();
  f.search = Array.from({ length: 17 }, (_, i) => 20 + i);
  await f.tick(6);
  assert.equal(active().length, 20);
  assert.equal(f.tracker.view().discovery.error, 'full');
  assert.ok(!f.row(36));
  const stored = f.raw();
  const closed = stored.find((r) => r.key === key(1));
  closed.link = { id: thread, left: 2, mode: 'fix' };
  writeFileSync(f.file, JSON.stringify(stored));
  await f.restart();
  assert.equal(f.tracker.view().rows.length, 35);
  assert.equal(f.row(1).linked, null);
  f.pr(1).state = 'OPEN';
  f.act('pause', 1);
  f.act('resume', 1);
  await setImmediate();
  assert.equal(f.row(1).done, true);
  assert.equal(f.row(1).nextCheck, null);
  assert.throws(() => f.act('add', 40, { url: key(40) }), /full/);
  assert.throws(() => f.act('refresh', 1), /full/);
  f.pr(20).state = 'CLOSED';
  await f.refresh(20);
  await f.tick(0);
  assert.ok(f.row(36));
  assert.equal(active().length, 20);
  f.act('remove', 21);
  f.act('refresh', 1);
  assert.throws(() => f.act('refresh', 2), /full/);
  assert.throws(() => f.act('add', 40, { url: key(40) }), /full/);
  await setImmediate();
  assert.equal(f.row(1).done, false);
  assert.equal(f.row(1).linked, null);
  assert.equal(active().length, 20);
  assert.equal(f.sent.length, 0);
});

test('only confirmed public authored diagnosis can be persistent. An existing finite grant must be removed first', async (t) => {
  const f = setup(t);
  for (const [i, change] of [
    (d) => (d.repository.visibility = 'PRIVATE'),
    (d) => (d.repository.visibility = 'INTERNAL'),
    (d) => delete d.repository.visibility,
    (d) => (d.repository.pullRequest.viewerDidAuthor = false),
    (d) => (d.repository.pullRequest.isDraft = true),
    (d) => (d.viewer.id = null),
  ].entries()) {
    change(f.data(i + 1));
    await f.add(i + 1);
    await assert.rejects(f.link(i + 1), /access/);
    await assert.rejects(f.link(i + 1, { mode: 'fix' }), /access/);
    await assert.rejects(f.link(i + 1, {}), /access/);
  }
  await f.add(7);
  for (const change of [{ mode: 'fix' }, { confirm: false }, { persistent: 'true' }])
    await assert.rejects(f.link(7, { persistent: true, ...change }), /access/);
  await f.link(7, { mode: 'fix' });
  assert.equal(f.row(7).linked.left, 3);
  await assert.rejects(f.link(7), /access/);
  f.act('unlink', 7);
  await f.link(7);
  assert.deepEqual(f.row(7).linked, {
    id: thread,
    mode: 'diagnose',
    persistent: true,
    left: null,
    inherited: false,
  });
  assert.equal(f.sent.length, 0);
});

test('limited PR requests send only team links and stop when visibility becomes unknown', async (t) => {
  const f = setup(t);
  await f.add(1);
  await f.link(1, { mode: 'fix' });
  f.comment(1, 11);
  f.pr(1).comments.nodes[0].authorAssociation = 'NONE';
  f.comment(1, 22);
  await f.refresh(1);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /#issuecomment-22/);
  assert.doesNotMatch(f.sent[0].text, /#issuecomment-11/);
  delete f.data(1).repository.visibility;
  f.pr(1).mergeStateStatus = 'DIRTY';
  await f.tick(10);
  assert.equal(f.row(1).linked, null);
  assert.equal(f.sent.length, 1);
});

test('baseline waits for a complete read. Fourteen daily batches survive restarts without replay or a sliding deadline', async (t) => {
  const f = setup(t);
  f.comment(1, 1);
  f.pr(1).mergeStateStatus = 'DIRTY';
  await f.add(1);
  f.beforeRead = () => {
    throw Error('github');
  };
  await f.link(1);
  f.comment(1, 2);
  f.pr(1).commits.nodes[0].commit.statusCheckRollup.state = 'FAILURE';
  f.beforeRead = null;
  await f.restart();
  await f.tick(15);
  await f.tick(15);
  assert.equal(f.row(1).pendingAt, null);
  assert.equal(f.sent.length, 0);
  for (let day = 1; day <= 14; day++) {
    f.now = new Date(2027, 0, 1 + day, 10).getTime();
    f.comment(1, day * 10);
    await f.tick(0);
    const first = f.now;
    assert.equal(f.row(1).pendingAt, first);
    await f.restart();
    assert.equal(f.row(1).pendingAt, first);
    f.now += 9 * minute;
    f.comment(1, day * 10 + 1);
    await f.refresh(1);
    assert.equal(f.row(1).nextCheck, first + 10 * minute);
    assert.equal(f.sent.length, day - 1);
    await f.tick(1);
    assert.equal(f.sent.length, day);
    assert.equal(f.row(1).pendingAt, null);
    assert.deepEqual(f.row(1).causes, ['comment']);
    assert.equal(f.row(1).linked.left, null);
    assert.equal(f.budget.view().used, 1);
    assert.match(f.sent.at(-1).text, /只读诊断/);
    assert.ok(f.sent.at(-1).text.includes('#issuecomment-' + (day * 10 + 1)));
    assert.doesNotMatch(f.sent.at(-1).text, /普通推送|untrusted message/);
  }
  await f.tick(60);
  assert.equal(f.sent.length, 14);
  assert.equal(f.row(1).exhausted, false);
});

test('repository rules inherit only for newly discovered PRs, start at a baseline and stop on revocation', async (t) => {
  const f = setup(t);
  f.tracker.mutate('discovery', { enabled: true });
  await setImmediate();
  await f.add(1);
  await f.link(1);
  f.now += minute;
  f.pr(2);
  f.now += minute;
  assert.throws(() => f.act('route', 1, { ...f.grant(1), persistent: false }), /access/);
  f.act('route', 1, f.grant(1));
  await f.restart();
  const [rule] = f.tracker.view().discovery.rules;
  assert.equal(rule.persistent, true);
  f.now += minute;
  f.search = [2, 3, 4, 5];
  f.pr(3).reviewDecision = 'CHANGES_REQUESTED';
  f.comment(3, 1);
  f.data(4).repository.visibility = 'PRIVATE';
  f.pr(5).baseRefName = 'release';
  await f.tick(6);
  assert.equal(f.row(2).linked, null);
  assert.equal(f.row(3).linked.inherited, true);
  assert.equal(f.row(3).linked.left, null);
  assert.equal(f.row(3).pendingAt, null);
  assert.ok(!f.row(4));
  assert.equal(f.row(5).linked, null);
  await f.add(6);
  assert.equal(f.row(6).linked, null);
  f.comment(3, 2);
  await f.tick(3);
  assert.equal(f.row(3).pendingAt, f.now);
  f.tracker.mutate('unroute', { id: rule.id });
  assert.equal(f.row(3).pendingAt, null);
  await f.restart();
  await f.tick(30);
  assert.equal(f.row(3).linked, null);
  assert.equal(f.row(1).linked.persistent, true);
  assert.equal(f.sent.length, 0);
});

test('a new change request may bypass batching but must still wait for cooldown and use a fresh head', async (t) => {
  const f = setup(t);
  await f.add(1);
  await f.link(1);
  f.comment(1, 1);
  await f.refresh(1);
  await f.tick(10);
  assert.equal(f.sent.length, 1);
  await f.tick(1);
  f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  await f.refresh(1);
  assert.equal(f.row(1).pendingAt, f.now);
  assert.equal(f.row(1).nextCheck, f.now + 2 * minute);
  await f.restart();
  await f.tick(1);
  assert.equal(f.sent.length, 1);
  const latest = 'c'.repeat(40);
  f.pr(1).headRefOid = latest;
  f.pr(1).commits.nodes[0].commit.oid = latest;
  await f.tick(1);
  assert.equal(f.sent.length, 2);
  assert.ok(f.sent.at(-1).text.includes(latest));
  assert.deepEqual(f.row(1).causes, ['request']);
});

test('shared quota defers both grant types to local midnight. Recheck resolved work and never downgrade fix safeguards', async (t) => {
  const f = setup(t);
  f.limit(1);
  f.now = f.budget.view().resetAt - 2 * minute;
  assert.ok(f.budget.reserve()); // The other delivery path already claimed the only batch.
  await f.add(1);
  await f.link(1);
  f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  await f.refresh(1);
  f.pr(2).mergeStateStatus = 'DIRTY';
  await f.add(2);
  await f.link(2, { mode: 'fix' });
  for (const n of [1, 2]) {
    assert.equal(f.row(n).pendingAt, f.now);
    assert.equal(f.row(n).nextCheck, f.budget.view().resetAt);
  }
  assert.equal(f.row(2).linked.left, 3);
  await f.restart();
  assert.equal(f.sent.length, 0);
  assert.equal(f.budget.view().used, 1);
  f.pr(1).reviewDecision = null;
  f.comment(2, 2);
  f.reads.length = 0;
  await f.tick(2);
  assert.deepEqual(f.reads.sort(), [1, 2]);
  assert.equal(f.row(1).pendingAt, null);
  assert.equal(f.row(2).linked.left, 2);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /只读诊断/);
  assert.doesNotMatch(f.sent[0].text, /普通推送/);
  f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  await f.refresh(1);
  assert.equal(f.sent.length, 1);
  await f.restart();
  await f.tick(24 * 60);
  assert.equal(f.sent.length, 2);
  assert.equal(f.row(1).pendingAt, null);
  assert.equal(f.budget.view().used, 1);
});

test('visibility, author, identity, branch, access or lifecycle changes cancel a queued batch', async (t) => {
  const f = setup(t);
  const changes = [
    (d) => (d.repository.visibility = 'PRIVATE'),
    (d) => delete d.repository.visibility,
    (d) => (d.repository.pullRequest.viewerDidAuthor = false),
    (d) => (d.viewer.id = 'another'),
    (d) => (d.repository.id = 'replacement'),
    (d) => (d.repository.pullRequest.id = 'different'),
    (d) => (d.repository.pullRequest.baseRefName = 'release'),
    (d) => (d.repository.pullRequest.headRepository.viewerPermission = 'READ'),
    (d) => (d.repository.pullRequest.state = 'CLOSED'),
    (d) => (d.repository.pullRequest.state = 'MERGED'),
  ];
  for (let n = 1; n <= changes.length; n++) {
    await f.add(n);
    await f.link(n);
    f.comment(n, 1);
    await f.refresh(n);
    assert.equal(f.row(n).pendingAt, f.now);
    changes[n - 1](f.data(n));
  }
  await f.tick(10);
  for (const r of f.tracker.view().rows) {
    assert.equal(r.pendingAt, null, r.key);
    assert.equal(r.linked, null, r.key);
  }
  assert.equal(f.sent.length, 0);
  assert.equal(f.budget.view().used, 0);
});

test('seen, unlink, pause or remove discard pending feedback, including when a read completes late', async (t) => {
  const f = setup(t);
  for (const n of [1, 2, 3, 4]) {
    await f.add(n);
    await f.link(n);
    f.comment(n, 1);
    await f.refresh(n);
    assert.equal(f.row(n).pendingAt, f.now);
  }
  f.act('seen', 1);
  assert.equal(f.row(1).pendingAt, null);
  f.act('remove', 4);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  f.beforeRead = () => hold;
  await f.tick(10);
  assert.equal(f.row(2).checking, true);
  f.act('unlink', 2);
  f.act('pause', 3);
  f.beforeRead = null;
  release();
  await setImmediate();
  f.act('resume', 3);
  await f.restart();
  await f.tick(30);
  assert.ok(!f.row(4));
  for (const n of [2, 3]) {
    assert.equal(f.row(n).pendingAt, null);
    assert.equal(f.row(n).linked, null);
  }
  assert.equal(f.sent.length, 0);
});

test('definite mailbox failures refund daily and finite quota, back off, then require manual refresh', async (t) => {
  for (const persistent of [true, false]) {
    const f = setup(t);
    await f.add(1);
    await f.link(1, { persistent });
    f.reply = () => {
      throw Error(f.sent.length === 1 ? 'noHost' : 'mailboxFull');
    };
    f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
    await f.refresh(1);
    const first = f.now;
    await f.refresh(1);
    assert.equal(f.sent.length, 1);
    assert.equal(f.row(1).sentAt, null);
    await f.tick(1);
    assert.equal(f.sent.length, 2);
    assert.equal(f.row(1).blocked, false);
    await f.restart();
    await f.tick(1);
    assert.equal(f.sent.length, 2);
    await f.tick(1);
    assert.equal(f.row(1).blocked, true);
    assert.equal(f.row(1).pendingAt, first);
    assert.equal(f.row(1).linked.left, persistent ? null : 3);
    assert.equal(f.budget.view().used, 0);
    f.reply = null;
    await f.restart();
    await f.tick(30);
    assert.equal(f.sent.length, 3);
    assert.equal(f.row(1).blocked, true);
    await f.refresh(1);
    assert.equal(f.sent.length, 4);
    assert.equal(f.row(1).pendingAt, null);
    assert.equal(f.row(1).blocked, false);
    assert.equal(f.row(1).linked.left, persistent ? null : 2);
    assert.equal(f.budget.view().used, 1);
  }
});

test('a stalled PR cannot prevent other fresh checks or claims. A sending journal becomes uncertain after restart', async (t) => {
  const f = setup(t);
  f.limit(null);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  for (let n = 1; n <= 5; n++) {
    await f.add(n);
    await f.link(n);
    f.comment(n, 1);
    await f.refresh(n);
  }
  f.reply = (text) => (text.includes('/pull/5 ') ? hold : 'started');
  await f.tick(10);
  assert.equal(f.sent.length, 5);
  assert.equal(f.budget.view().used, 5);
  assert.equal(f.raw().find((r) => r.key === key(5)).delivery, 'sending');
  assert.ok(
    f.tracker
      .view()
      .rows.slice(1)
      .every((r) => r.delivery === 'started'),
  );
  await f.restart();
  assert.equal(f.row(5).delivery, 'uncertain');
  assert.equal(f.row(5).linked, null);
  assert.equal(f.row(5).pendingAt, null);
  assert.equal(f.sent[0].signal.aborted, true);
  release('started');
  await f.refresh(5);
  await f.tick(60);
  assert.equal(f.sent.length, 5);
  assert.equal(f.row(5).delivery, 'uncertain');
  assert.equal(f.budget.view().used, 5);
});

test('an unknown response, exception or cancellation during send stops only the affected grant and keeps its claim', async (t) => {
  const f = setup(t);
  let release;
  for (const [i, reply] of [
    () => 'unrecognized',
    () => {
      throw Error('lost');
    },
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  ].entries()) {
    const n = i + 1;
    await f.add(n);
    await f.link(n);
    f.reply = reply;
    f.pr(n).reviewDecision = 'CHANGES_REQUESTED';
    await f.refresh(n);
    if (release) {
      f.act('unlink', n);
      assert.equal(f.sent.at(-1).signal.aborted, true);
      release('started');
    }
    await f.refresh(n);
    assert.equal(f.row(n).delivery, 'uncertain');
    assert.equal(f.row(n).linked, null);
    assert.equal(f.row(n).pendingAt, null);
  }
  await f.restart();
  await f.tick(30);
  assert.equal(f.sent.length, 3);
  assert.equal(f.budget.view().used, 3);
  assert.ok(f.tracker.view(true).rows.every((r) => r.delivery === 'uncertain'));
});

test('failed accounting retains the pending timestamp. A failed journal cannot dispatch and refunds the unused ticket', async (t) => {
  const f = setup(t);
  await f.add(1);
  await f.link(1);
  writeFileSync(join(f.dataDir, 'delivery-budget-v1.json'), '{');
  await f.restart();
  f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  await f.refresh(1);
  assert.equal(f.budget.view().problem, 'storage');
  assert.equal(f.sent.length, 0);
  assert.equal(f.raw()[0].pendingAt, f.now);
  assert.equal(f.row(1).linked.left, null);
  const other = setup(t);
  await other.add(1);
  await other.link(1);
  mkdirSync(other.file + '.tmp');
  other.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  await other.refresh(1);
  assert.equal(other.tracker.view().storageError, true);
  assert.equal(other.sent.length, 0);
  assert.equal(other.row(1).delivery, null);
  assert.equal(other.row(1).sentAt, null);
  assert.equal(other.budget.view().used, 0);
});

test('a check started before midnight cannot spend the next day’s quota on a stale response', async (t) => {
  const f = setup(t);
  await f.add(1);
  await f.link(1);
  f.now = f.budget.view().resetAt - minute;
  f.pr(1).reviewDecision = 'CHANGES_REQUESTED';
  let release;
  f.beforeRead = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  await f.refresh(1);
  f.now += minute;
  f.data(1).repository.visibility = 'PRIVATE';
  f.beforeRead = null;
  release();
  await setImmediate();
  assert.equal(f.row(1).linked, null);
  assert.equal(f.row(1).pendingAt, null);
  assert.equal(f.sent.length, 0);
  assert.equal(f.budget.view().used, 0);
});

test('a baseline review returning unchanged cannot replay. Only a new revision joins a later batch', async (t) => {
  const f = setup(t);
  f.comment(1, 1);
  const pr = f.pr(1);
  const item = pr.comments.nodes.pop();
  item.url = 'https://github.com/' + repo + '/pull/1#discussion_r9';
  const review = { id: 'T', isOutdated: false, comments: { nodes: [item] } };
  pr.reviewThreads.nodes.push(review);
  await f.add(1);
  await f.link(1);
  review.isOutdated = true;
  await f.tick(10);
  await f.restart();
  review.isOutdated = false;
  await f.tick(10);
  assert.equal(f.row(1).pendingAt, null);
  pr.mergeStateStatus = 'DIRTY';
  await f.tick(3);
  await f.tick(10);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.row(1).causes, ['conflict']);
  assert.doesNotMatch(f.sent[0].text, /discussion_r9|普通推送/);
  item.updatedAt = new Date(f.now).toISOString();
  await f.tick(3);
  await f.tick(10);
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.row(1).causes, ['review']);
  assert.match(f.sent[1].text, /discussion_r9/);
});

function combined(t) {
  const f = setup(t);
  const state = { login: viewer.login, account: viewer.id, rows: [] };
  const messages = [];
  const inbox = createInbox(
    f.dataDir,
    async (_, text) => {
      messages.push(text);
      return 'mailbox';
    },
    () => f.now,
    f.budget,
  );
  inbox.set(
    {
      enabled: true,
      persistent: true,
      pushRevision: 0,
      login: state.login,
      confirm: true,
      thread: '00000000-0000-4000-8000-000000000002',
    },
    state,
  );
  t.after(() => inbox.stop());
  const check = () => inbox.deliver(state, f.tracker.view(true).rows);
  return { f, state, inbox, messages, check };
}

test('PR and issue delivery compete for batch 20. Only the remaining item can resume at midnight', async (t) => {
  const { f, state, inbox, messages, check } = combined(t);
  await f.add(1);
  await f.link(1);
  for (let i = 0; i < 19; i++) assert.ok(f.budget.reserve());
  f.now = f.budget.view().resetAt - 11 * minute;
  f.comment(1, 1);
  await f.refresh(1);
  const url = 'https://github.com/sample/atlas/issues/2';
  state.rows.push({
    url,
    state: 'OPEN',
    events: [
      {
        kind: 'IssueComment',
        author: 'maintainer',
        role: 'MEMBER',
        updated: new Date(f.now).toISOString(),
        url: url + '#issuecomment-2',
        digest: 'first',
      },
    ],
  });
  await check();
  assert.equal(inbox.view().pendingCount, 1);
  f.now += 10 * minute;
  await Promise.all([f.refresh(1), check()]);
  assert.equal(f.budget.view().used, 20);
  assert.equal(messages.length + f.sent.length, 1);
  assert.equal(inbox.view().pendingCount + Number(f.row(1).pendingAt !== null), 1);
  f.now += minute;
  await Promise.all([f.refresh(1), check()]);
  assert.equal(f.sent.length, 1);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].includes('/issues/2#issuecomment-2'));
  assert.ok(!messages[0].includes('/pull/1'));
  assert.equal(f.budget.view().used, 1);
  assert.equal(inbox.view().pendingCount, 0);
});

test('unlinking a dedicated PR must not transfer its queued feedback to the general chat', async (t) => {
  const { f, inbox, messages, check } = combined(t);
  await f.add(1);
  await f.link(1);
  f.now += minute;
  f.comment(1, 1);
  await f.refresh(1);
  assert.ok(f.row(1).pendingAt);
  f.act('unlink', 1);
  await check();
  assert.equal(inbox.view().pendingCount, 0);
  await f.tick(10);
  await check();
  assert.equal(messages.length, 0);
  f.comment(1, 2);
  await f.refresh(1);
  await check();
  await f.tick(10);
  await check();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /issuecomment-2/);
});
