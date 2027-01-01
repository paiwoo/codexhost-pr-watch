import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIssues } from '../backend/issues.mjs';
import { activate } from '../backend/index.mjs';
import { sample } from './issue-fixture.mjs';
import { replaceFile } from '../backend/replace.mjs';
const id = 'I10476',
  thread = '00000000-0000-4000-8000-000000000001';
function setup(count) {
  const dir = mkdtempSync(join(tmpdir(), 'iw-flow-')),
    f = sample(count);
  const path = join(dir, 'issues-v1.json');
  let x = createIssues(dir, f.read);
  const read = (p = {}) => x.handle('issuesList', { id, ...p });
  const doIt = async (action, p) => x.handle(action, { id, revision: (await read()).revision, ...p });
  async function refresh() {
    let token;
    for (let i = 0; i < 500; i++) {
      const r = await doIt('issuesRefresh', { token });
      if (!r.token) return r;
      token = r.token;
    }
    throw Error('loop');
  }
  return {
    dir,
    f,
    path,
    read,
    doIt,
    refresh,
    restart() {
      x.stop();
      x = createIssues(dir, f.read);
    },
  };
}
test('historical timeline and open search have independent pagination; only read queries', async () => {
  const x = setup(101);
  assert.equal(x.f.calls.length, 0);
  assert.equal((await x.refresh()).total, 101);
  const v = await x.read();
  assert.equal(v.rows.length, 12);
  assert.equal((await x.read({ start: 96 })).rows.length, 5);
  assert.equal(v.rows[0].count, 27);
  assert.equal(v.rows[0].events[2].bot, true);
  assert.equal(v.rows[0].events[0].role, 'NONE');
  assert.equal((await x.read({ offset: 24 })).rows[0].events[2].mine, true);
  assert.equal(v.rows[0].reviewed, false);
  for (const a of x.f.calls) {
    assert.equal(a[0], 'graphql');
    assert.match(a[2], /^query=query Contribution/);
    assert.doesNotMatch(a[2], /mutation/);
    if (a[2].includes('ContributionSearch')) assert.equal(a[4], 'q=is:issue is:public is:open author:demo');
  }
});
test('manual review persists, duplicate pages and edits, submit/reply mappings survive restart', async () => {
  const x = setup();
  await x.refresh();
  await x.doIt('issuesBind', { thread: 'thread://' + thread + '?hostId=local' });
  await x.doIt('issuesBind', { event: 'C1', thread });
  await x.doIt('issuesMark', { reviewed: true });
  x.restart();
  x.f.duplicate = true;
  const v = await x.refresh();
  assert.equal(v.rows[0].reviewed, true);
  assert.equal(v.rows[0].count, 27);
  x.f.edited = true;
  x.f.body = 'Evidence?';
  await x.refresh();
  const r = (await x.read()).rows[0];
  assert.equal(r.reviewed, false);
  assert.equal(r.events[0].edited, true);
  assert.equal(r.events[1].thread, thread);
  assert.equal(r.thread, thread);
  assert.equal(
    (await x.doIt('issuesBind', { thread: 'thread://' + thread + '?hostId=remote' })).problem,
    'thread',
  );
  assert.equal((await x.doIt('issuesBind', { thread: '' })).rows[0].thread, '');
});
test('tracked closures and reopenings retain events and never imply review', async () => {
  const x = setup();
  await x.refresh();
  x.f.closed = true;
  await x.refresh();
  let r = (await x.read({ offset: 24 })).rows.find((r) => r.id === id);
  assert.equal(r.state, 'CLOSED');
  assert.equal(r.events.at(-1).kind, 'ClosedEvent');
  await x.doIt('issuesMark', { reviewed: true });
  x.f.closed = false;
  x.f.reopened = true;
  await x.refresh();
  r = (await x.read({ offset: 24 })).rows[0];
  assert.equal(r.state, 'OPEN');
  assert.equal(r.events.at(-1).kind, 'ReopenedEvent');
  assert.equal(r.reviewed, false);
});
test('failed reads never replace a good snapshot', async () => {
  const x = setup();
  await x.refresh();
  const old = readFileSync(x.path, 'utf8');
  for (const bad of [
    { fail: 'limit' },
    { partial: true },
    { fail: 'login' },
    { user: { id: 'B', login: 'different' } },
    { override: () => ({ errors: [{}] }) },
    {
      override: (node) => {
        node.repository.visibility = 'PRIVATE';
      },
    },
    {
      override: (n) => {
        n.viewerDidAuthor = false;
      },
    },
    {
      override: (n) => {
        n.__typename = 'PullRequest';
        n.number = 2378;
      },
    },
    {
      override: (n, o) => {
        if (o) n.timelineItems.totalCount++;
      },
    },
    {
      override: (n, o) => {
        if (o) n.timelineItems.pageInfo.endCursor = '10';
      },
    },
  ]) {
    Object.assign(x.f, { fail: null, partial: false, user: { id: 'U', login: 'demo' }, override: null }, bad);
    assert.ok((await x.refresh()).problem);
    assert.equal(readFileSync(x.path, 'utf8'), old);
  }
});
test('activation returns independent handles, no sessions, no issue timers or PR mutations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iw-act-'));
  const methods = {};
  const stop = activate({
    dataDir: dir,
    handle: (k, h) => (methods[k] = h),
    activity: {
      read() {
        throw Error('unexpected');
      },
    },
  });
  try {
    assert.equal((await methods.issuesList({})).total, 0);
    assert.equal(methods.list().rows.length, 0);
    assert.equal(methods.issuesLink, undefined);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    stop();
  }
});
test('stale revisions and damaged storage fail closed', async () => {
  const x = setup();
  await x.refresh();
  assert.equal((await x.doIt('issuesMark', { reviewed: true, revision: 0 })).problem, 'stale');
  writeFileSync(x.path, '{');
  x.restart();
  assert.equal((await x.read()).problem, 'storage');
  assert.equal(readFileSync(x.path, 'utf8'), '{');
});
test('Windows transient retry is bounded, no replay on other errors', () => {
  let i = 0;
  const fn = () => {
    if (++i < 3) throw Object.assign(Error(), { code: 'EPERM' });
  };
  replaceFile('a', 'b', fn, true);
  assert.equal(i, 3);
  i = 0;
  assert.throws(() => replaceFile('a', 'b', fn, false));
  assert.equal(i, 1);
  i = 0;
  assert.throws(() =>
    replaceFile(
      'a',
      'b',
      () => {
        i++;
        throw Object.assign(Error(), { code: 'EBUSY' });
      },
      true,
    ),
  );
  assert.equal(i, 5);
});

const bodyCalls = (f) => f.calls.filter((a) => /title|timelineItems|body/i.test(a[2]));
for (const [reason, alter] of Object.entries({
  private: (r) => (r.data.node.repository.visibility = 'PRIVATE'),
  internal: (r) => (r.data.node.repository.visibility = 'INTERNAL'),
  author: (r) => (r.data.node.viewerDidAuthor = false),
  type: (r) => (r.data.node.__typename = 'PullRequest'),
  missing: (r) => (r.data.node = null),
  visibility: (r) => delete r.data.node.repository.visibility,
  account: (r) => (r.data.viewer = { id: 'another', login: 'demo' }),
  identity: (r) => (r.data.node.id = 'wrong'),
  errors: (r) => (r.errors = [{ type: 'RATE_LIMITED' }]),
}))
  test('unlisted old issue fails scope before any content: ' + reason, async () => {
    const x = setup(1);
    await x.refresh();
    await x.doIt('issuesMark', { reviewed: true });
    await x.doIt('issuesBind', { thread });
    x.restart();
    const snapshot = readFileSync(x.path);
    x.f.calls.length = 0;
    x.f.numbers = [];
    x.f.scope = alter;
    assert.ok((await x.refresh()).problem);
    assert.equal(bodyCalls(x.f).length, 0);
    assert.equal(x.f.calls.filter((a) => a[2].includes('ContributionScope')).length, 1);
    assert.deepEqual(readFileSync(x.path), snapshot);
    assert.equal((await x.read()).rows[0].state, 'OPEN');
  });
test('newly discovered item denied at preflight has zero content calls', async () => {
  const x = setup(1);
  x.f.scope = (r) => (r.data.node.repository.visibility = 'PRIVATE');
  assert.ok((await x.refresh()).problem);
  assert.equal(bodyCalls(x.f).length, 0);
  assert.equal((await x.read()).total, 0);
});
test('each page requires fresh scope and a rejected page has zero content calls', async () => {
  const x = setup(1);
  await x.refresh();
  const before = readFileSync(x.path);
  x.f.calls.length = 0;
  let checks = 0;
  x.f.scope = (r) => {
    if (++checks === 2) r.data.node.repository.visibility = 'PRIVATE';
  };
  assert.ok((await x.refresh()).problem);
  assert.equal(checks, 2);
  assert.equal(bodyCalls(x.f).length, 1);
  assert.equal(bodyCalls(x.f).filter((a) => a.includes('after=10')).length, 0);
  assert.deepEqual(readFileSync(x.path), before);
});
test('tracked public closed issue remains readable with scope on every page', async () => {
  const x = setup(1);
  await x.refresh();
  x.f.calls.length = 0;
  x.f.closed = true;
  assert.equal((await x.refresh()).rows[0].state, 'CLOSED');
  assert.equal(bodyCalls(x.f).length, 3);
  for (const a of bodyCalls(x.f)) {
    const prev = x.f.calls[x.f.calls.indexOf(a) - 1];
    assert.match(prev[2], /ContributionScope/);
    assert.doesNotMatch(prev[2], /title|timelineItems|body/i);
    assert.ok(prev.includes('id=' + id));
    assert.ok(a.includes('id=' + id));
  }
});
test('visibility changes between checks and content return invalidate all staged changes', async () => {
  const x = setup(1);
  await x.refresh();
  const before = readFileSync(x.path);
  x.f.calls.length = 0;
  x.f.override = (n) => {
    n.repository.visibility = 'PRIVATE';
  };
  assert.ok((await x.refresh()).problem);
  assert.equal(bodyCalls(x.f).length, 1);
  assert.deepEqual(readFileSync(x.path), before);
});
