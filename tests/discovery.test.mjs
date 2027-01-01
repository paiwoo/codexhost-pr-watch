import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { createTracker } from '../backend/index.mjs';

function setup(t) {
  const parent = realpathSync(tmpdir());
  const dataDir = mkdtempSync(join(parent, 'prwatch-sync-'));
  const f = {
    now: Date.parse('2026-08-10T12:00:00.420Z'),
    viewer: { id: 'id1', login: 'sam' },
    queries: [],
    inbox: [],
    pages: [[]],
    sent: [],
    changes: new Map(),
  };
  const commands = {
    github: async (args) => {
      const query = args.find((x) => x.startsWith('query='));
      if (query?.includes('search(')) {
        const search = args.find((x) => x.startsWith('q='));
        f.queries.push(search);
        if (f.fail) throw Error(f.fail);
        if (f.pause) await f.pause;
        const i = Number(args.find((x) => x.startsWith('after='))?.slice(6) ?? 0);
        return {
          data: {
            viewer: f.viewer,
            search: {
              nodes: f.pages[i],
              pageInfo: { hasNextPage: i + 1 < f.pages.length, endCursor: String(i + 1) },
            },
          },
        };
      }
      const number = Number(args.find((x) => x.startsWith('number='))?.slice(7));
      f.inbox.push(number);
      const creation = f.pages.flat().find((p) => p.number === number)?.createdAt;
      const head = 'a'.repeat(40);
      return {
        data: {
          viewer: f.viewer,
          repository: {
            id: 'upstream',
            visibility: 'PUBLIC',
            nameWithOwner: 'sample/atlas',
            pullRequest: {
              __typename: 'PullRequest',
              id: `p${number}`,
              createdAt: creation,
              number,
              state: 'OPEN',
              title: 'test',
              viewerDidAuthor: true,
              isDraft: false,
              headRefName: 'topic',
              headRefOid: head,
              baseRefName: 'main',
              baseRefOid: 'b'.repeat(40),
              headRepository: {
                id: 'r',
                nameWithOwner: 'sam/atlas',
                viewerPermission: 'WRITE',
                defaultBranchRef: { name: 'main' },
              },
              mergeStateStatus: 'DIRTY',
              comments: { nodes: [] },
              reviews: { nodes: [] },
              reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
              commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'FAILURE' } } }] },
              ...f.changes.get(number),
            },
          },
        },
      };
    },
    notify: async (...args) => {
      f.sent.push(args);
      return 'started';
    },
  };
  const start = () => createTracker({ dataDir }, commands, () => f.now);
  let tracker = start();
  f.view = () => tracker.view();
  f.mutate = (action, params) => tracker.mutate(action, params);
  f.toggle = async (enabled) => {
    f.mutate('discovery', { enabled });
    await setImmediate();
  };
  f.tick = async (minutes = 6) => {
    f.now += minutes * 60000;
    tracker.tick();
    await setImmediate();
  };
  f.restart = async () => {
    tracker.stop();
    tracker = start();
    await setImmediate();
  };
  f.pr = (n, at = f.now, extra = {}) => ({
    __typename: 'PullRequest',
    id: `p${n}`,
    number: n,
    repository: { nameWithOwner: 'Sample/Atlas', visibility: 'PUBLIC' },
    viewerDidAuthor: true,
    createdAt: new Date(at).toISOString(),
    state: 'OPEN',
    ...extra,
  });
  t.after(() => {
    tracker.stop();
    const dir = realpathSync(dataDir);
    assert.equal(dirname(dir), parent);
    assert.match(basename(dir), /^prwatch-sync-[a-z0-9]{6}$/i);
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}

test('opt in to new, open, authored PRs only; paginate, deduplicate and never enable repairs', async (t) => {
  const f = setup(t);
  assert.equal(f.view().discovery.enabled, false);
  await f.tick();
  assert.equal(f.queries.length, 0);
  const since = f.now;
  await f.toggle(true);
  assert.equal(f.view().discovery.since, since);
  assert.equal(f.view().discovery.login, 'sam');
  assert.match(f.queries[0], /is:pr is:open author:@me created:>2026-08-10T12:06:00Z/);
  f.pages = [
    [
      f.pr(1, since - 1),
      f.pr(2, since),
      f.pr(3, since + 1000, { state: 'CLOSED' }),
      f.pr(4, since + 1000, { viewerDidAuthor: false }),
      f.pr(5, since + 1000, { state: 'MERGED' }),
      f.pr(7, since + 1000, { repository: { nameWithOwner: 'Sample/Atlas' } }),
    ],
    [f.pr(6, since + 2000), f.pr(6, since + 2000)],
  ];
  await f.tick();
  assert.deepEqual(f.inbox, [6]);
  assert.equal(f.view().rows[0].linked, null);
  assert.equal(f.view().rows[0].stage, 'action');
  assert.equal(f.sent.length, 0);
  f.mutate('remove', { key: 'sample/atlas#6' });
  await f.restart();
  await f.tick();
  assert.equal(f.view().rows.length, 0);
  await f.toggle(false);
  const before = f.queries.length;
  await f.tick();
  assert.equal(f.queries.length, before);
  const whileOff = f.pr(7);
  await f.tick();
  f.pages = [[whileOff]];
  await f.toggle(true);
  assert.equal(f.view().discovery.since, f.now);
  assert.equal(f.view().rows.length, 0);
});

async function authorize(t, mode = 'fix') {
  const f = setup(t);
  await f.toggle(true);
  const key = 'sample/atlas#20';
  const thread = '00000000-0000-4000-8000-000000000001';
  f.mutate('add', { url: key });
  await setImmediate();
  const { head, target, scope } = f.view().rows[0];
  const grant = { key, thread, head, mode, target, scope: scope?.id, confirm: true };
  assert.throws(() => f.mutate('route', grant), /access/);
  f.mutate('link', grant);
  await setImmediate();
  assert.throws(() => f.mutate('route', { ...grant, confirm: false }), /access/);
  assert.throws(() => f.mutate('route', { ...grant, mode: mode === 'fix' ? 'diagnose' : 'fix' }), /access/);
  assert.throws(() => f.mutate('route', { ...grant, scope: 'stale' }), /access/);
  f.now += 60000;
  f.mutate('route', grant);
  assert.equal(f.sent.length, 1);
  f.sent.length = 0;
  f.byNumber = (number) => f.view().rows.find((row) => row.key.endsWith('#' + number));
  return f;
}

test('reuse only an explicit matching rule for newly created PRs and revoke inherited grants', async (t) => {
  const f = await authorize(t);
  const [rule] = f.view().discovery.rules;
  assert.equal(rule.mode, 'fix');
  const since = rule.since;
  await f.restart();
  f.pages = [[f.pr(19, since - 1000)]];
  await f.tick();
  assert.equal(f.byNumber(19).linked, null);
  f.pages = [[f.pr(21, since + 1000), f.pr(22, since + 2000)]];
  f.changes.set(22, { baseRefName: 'release' });
  await f.tick();
  await f.tick(0.2);
  assert.equal(f.byNumber(22).linked, null);
  assert.equal(f.byNumber(21).linked.left, 2);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], rule.thread);
  assert.match(f.sent[0][1], /普通推送/);
  await f.restart();
  await f.tick();
  assert.equal(f.sent.length, 1);
  f.mutate('unroute', { id: rule.id });
  assert.equal(f.byNumber(21).linked, null);
  assert.equal(f.byNumber(20).linked.mode, 'fix');
  f.pages = [[f.pr(23, f.now + 1000)]];
  await f.tick();
  assert.equal(f.byNumber(23).linked, null);
  assert.equal(f.sent.length, 1);
});

test('preserve read-only analysis, skip mismatched sources and never re-link paused or manual PRs', async (t) => {
  const f = await authorize(t, 'diagnose');
  f.changes.set(30, {
    headRepository: {
      id: 'replacement',
      nameWithOwner: 'sam/atlas',
      viewerPermission: 'WRITE',
      defaultBranchRef: { name: 'main' },
    },
  });
  f.changes.set(31, { id: 'substitute' });
  f.changes.set(32, { isDraft: true });
  for (const n of [30, 31, 32, 33]) {
    f.pages = [[f.pr(n, f.now + 1000)]];
    await f.tick();
    if (!f.byNumber(n).lastCheck) await f.tick(0.2);
    assert.equal(f.byNumber(n).error, null);
    if (n < 33) assert.equal(f.byNumber(n).linked, null);
  }
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0][1], /只读诊断/);
  assert.equal(f.byNumber(33).linked.mode, 'diagnose');
  f.mutate('pause', { key: 'sample/atlas#33' });
  f.mutate('resume', { key: 'sample/atlas#33' });
  f.mutate('add', { url: 'sample/atlas#34' });
  await f.tick();
  assert.equal(f.byNumber(33).linked, null);
  assert.equal(f.byNumber(34).linked, null);
  f.pages = [[f.pr(35, f.now + 1000)]];
  await f.tick();
  if (!f.byNumber(35).lastCheck) await f.tick(0.2);
  assert.equal(f.byNumber(35).linked.mode, 'diagnose');
  await f.toggle(false);
  await f.restart();
  assert.equal(f.byNumber(35).linked, null);
  assert.equal(f.view().discovery.rules.length, 0);
  assert.equal(f.byNumber(20).linked.mode, 'diagnose');
});

test('a first maintainer comment alone starts a single task for a future eligible PR', async (t) => {
  const f = await authorize(t);
  const created = f.now + 1000;
  f.pages = [[f.pr(36, created)]];
  f.changes.set(36, {
    createdAt: new Date(created).toISOString(),
    comments: {
      nodes: [{ id: 'c1', updatedAt: 'now', authorAssociation: 'MEMBER', author: { login: 'reviewer' } }],
    },
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    commits: { nodes: [{ commit: { oid: 'a'.repeat(40), statusCheckRollup: { state: 'SUCCESS' } } }] },
  });
  await f.tick();
  assert.equal(f.byNumber(36).news, true);
  assert.deepEqual(f.byNumber(36).causes, ['comment']);
  assert.equal(f.sent.length, 1);
  await f.restart();
  await f.tick(15);
  assert.equal(f.sent.length, 1);
});

test('a changed account, a late response after turning off, or an outage cannot enroll PRs', async (t) => {
  const f = setup(t);
  await f.toggle(true);
  const since = f.now;
  f.pages = [[f.pr(11, since + 5000)]];
  f.viewer = { id: 'id2', login: 'other' };
  await f.tick();
  assert.equal(f.view().discovery.error, 'accountChanged');
  assert.equal(f.view().rows.length, 0);
  f.viewer = { id: 'id1', login: 'sam' };
  f.fail = 'github';
  await f.tick(30);
  assert.equal(f.view().discovery.error, 'github');
  assert.equal(f.view().rows.length, 0);
  f.fail = null;
  let finish;
  f.pause = new Promise((r) => {
    finish = r;
  });
  await f.tick(65);
  assert.equal(f.view().discovery.checking, true);
  await f.toggle(false);
  finish();
  await setImmediate();
  await f.restart();
  assert.equal(f.view().discovery.enabled, false);
  assert.equal(f.view().rows.length, 0);
});

test('preserve existing watches, paused state and the original start across restart and delayed discovery', async (t) => {
  const f = setup(t);
  f.mutate('add', { url: 'sample/atlas#15' });
  await setImmediate();
  f.mutate('pause', { key: 'sample/atlas#15' });
  await f.toggle(true);
  const since = f.now;
  f.now += 60 * 60_000;
  f.pages = [[f.pr(15, since + 2000), f.pr(16, since + 3000)]];
  await f.restart();
  assert.equal(f.view().discovery.since, since);
  assert.equal(f.view().rows.length, 2);
  assert.equal(f.view().rows.find((r) => r.key.endsWith('#15')).paused, true);
  await f.toggle(false);
  assert.equal(f.view().rows.length, 2);
  assert.equal(f.view().rows.find((r) => r.key.endsWith('#16')).linked, null);
  assert.equal(f.sent.length, 0);
});

test('full lists never evict a watch or lose overflow, and rate limits do not advance the window', async (t) => {
  const f = setup(t);
  await f.toggle(true);
  const since = f.now;
  f.fail = 'limit';
  await f.tick();
  assert.equal(f.view().discovery.error, 'limit');
  const checks = f.queries.length;
  await f.tick(55);
  assert.equal(f.queries.length, checks);
  f.fail = null;
  f.pages = [Array.from({ length: 21 }, (_, i) => f.pr(i + 1, since + 1000 * (i + 1)))];
  await f.tick();
  assert.equal(f.view().rows.length, 20);
  assert.equal(f.view().discovery.error, 'full');
  assert.equal(
    f.view().rows.some((row) => row.key.endsWith('#21')),
    false,
  );
  f.mutate('remove', { key: 'sample/atlas#1' });
  await f.tick();
  assert.equal(f.view().rows.length, 20);
  assert.ok(f.view().rows.some((row) => row.key.endsWith('#21')));
  assert.ok(!f.view().rows.some((row) => row.key.endsWith('#1')));
  assert.equal(f.sent.length, 0);
});
