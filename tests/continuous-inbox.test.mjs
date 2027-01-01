import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { createBudget } from '../backend/budget.mjs';
import { createInbox } from '../backend/inbox.mjs';
import { createIssues } from '../backend/issues.mjs';
import { sample } from './issue-fixture.mjs';

const thread = '00000000-0000-4000-8000-000000000003';
const minute = 60_000;
const hour = 60 * minute;
const windowMs = 10 * minute;
const first = 10476;
const second = 9190;

function setup(t, count = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'continuous-'));
  const f = sample(count);
  f.events = 2;
  const x = {
    f,
    dir,
    calls: [],
    pulls: [],
    changes: new Map(),
    time: new Date(2026, 1, 1, 10).getTime(),
    file: join(dir, 'contribution-inbox-v1.json'),
  };
  x.edit = (n = first, changes = {}) =>
    x.changes.set(n, {
      authorAssociation: 'MEMBER',
      updatedAt: new Date(x.time + 1000).toISOString(),
      ...changes,
    });
  f.override = (node) => {
    Object.assign(node.timelineItems.nodes[0], x.changes.get(node.number));
    x.alter?.(node);
  };
  const runtime = {
    now: () => x.time,
    later(fn, ms) {
      assert.ok(!x.timer, 'only the existing sync timer should be armed');
      return (x.timer = { fn, at: x.time + ms });
    },
    clear(timer) {
      if (timer === x.timer) x.timer = null;
    },
    pullView: () => x.pulls,
  };
  const notify = async (id, message, signal) => {
    x.calls.push({ id, message, signal });
    return x.reply ? x.reply() : 'mailbox';
  };
  const read = (args) => (x.read ? x.read(args) : f.read(args));
  x.restart = () => {
    x.app?.stop();
    x.budget = createBudget(dir, runtime.now);
    const inbox = createInbox(dir, notify, runtime.now, x.budget);
    x.app = createIssues(dir, read, { ...runtime, inbox });
  };
  x.restart();
  t.after(() => x.app.stop());
  x.status = () => x.app.handle('issuesStatus');
  x.act = async (action, params) => {
    const s = await x.app.handle('issuesList');
    return x.app.handle(action, {
      revision: s.revision,
      login: s.login,
      autoRevision: s.auto.revision,
      pushRevision: s.inbox.revision,
      confirm: true,
      ...params,
    });
  };
  x.refresh = async () => {
    let v;
    do {
      v = await x.act('issuesRefresh', { token: v?.token });
    } while (v.token);
    assert.ok(!v.problem);
    return v;
  };
  x.enable = async (options = { persistent: true }) => {
    await x.refresh();
    assert.ok((await x.act('issuesAuto', { enabled: true })).auto.enabled);
    const v = await x.act('inbox', { enabled: true, thread, ...options });
    assert.ok(v.inbox.enabled);
    return v;
  };
  x.tick = async (delay) => {
    const timer = x.timer;
    assert.ok(timer);
    if (delay !== undefined) assert.equal(timer.at - x.time, delay);
    x.timer = null;
    x.time = timer.at;
    await timer.fn();
    return (await x.status()).inbox;
  };
  return x;
}

test('a permanent grant is explicit, bound to manual opt-in and starts at the grant time', async (t) => {
  const x = setup(t);
  const grant = { enabled: true, thread, persistent: true };
  await x.refresh();
  assert.equal((await x.act('inbox', grant)).problem, 'stale');
  await x.act('issuesAuto', { enabled: true });
  assert.equal((await x.act('inbox', { ...grant, confirm: false })).problem, 'invalid');
  assert.equal((await x.act('inbox', { ...grant, persistent: 'true' })).problem, 'invalid');
  const { inbox } = await x.act('inbox', grant);
  assert.equal(inbox.persistent, true);
  assert.equal(inbox.left, null);
  assert.equal(inbox.pendingAt, null);
  assert.equal(inbox.blockedCount, 0);
  assert.equal((await x.act('inbox', grant)).problem, 'invalid');
  x.edit(first, { updatedAt: new Date(x.time).toISOString() });
  assert.equal((await x.tick(hour)).pendingCount, 0);
  x.edit();
  x.time += 2000;
  assert.equal((await x.refresh()).inbox.pendingCount, 0);
  assert.equal((await x.tick(hour)).pendingCount, 1);
  assert.equal((await x.act('inbox', { enabled: false })).inbox.pendingCount, 0);
  await x.act('inbox', grant);
  x.restart();
  assert.equal((await x.tick(hour)).pendingCount, 0);
  assert.equal(x.calls.length, 0);
});

test('only repository humans enter the continuous queue, while other events stay local', async (t) => {
  const x = setup(t, 7);
  await x.enable();
  const [a, b, c, d, e, f, g] = x.f.numbers;
  x.edit(a, { authorAssociation: 'NONE' });
  x.edit(b, { author: { login: 'robot', __typename: 'Bot' } });
  x.edit(c, { author: { login: 'automation[bot]', __typename: 'User' } });
  x.edit(d, { viewerDidAuthor: true });
  x.edit(e, { author: { login: 'service', __typename: 'App' } });
  x.edit(f, { author: null });
  x.edit(g, { author: { login: 'demo', __typename: 'User' } });
  x.f.closed = true;
  const date = new Date(x.time + 1000).toISOString();
  x.alter = (node) => {
    for (const e of node.timelineItems.nodes) {
      if (e.__typename === 'IssueComment') continue;
      e.actor = { login: 'owner', __typename: 'User' };
      e.createdAt = date;
    }
  };
  assert.equal((await x.tick(hour)).pendingCount, 0);
  x.f.closed = false;
  x.f.reopened = true;
  assert.equal((await x.tick(hour)).pendingCount, 0);
  const list = await x.act('issuesList', { id: 'I' + a });
  assert.equal(list.rows[0].events.at(-1).kind, 'ReopenedEvent');
  assert.equal(list.rows[0].feedback.latest.role, 'NONE');
  assert.equal(x.calls.length, 0);
  assert.equal(x.budget.view().used, 0);
});

test('one fixed window survives a manual read and restart, merges fresh issues, and continues past three', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  const queued = await x.tick(hour);
  assert.equal(queued.pendingAt, x.time);
  assert.equal(queued.pendingCount, 1);
  assert.equal(x.budget.view().used, 0);
  x.time += 4 * minute;
  x.edit(first, { authorAssociation: 'OWNER', body: 'untrusted comment' });
  x.edit(second, { authorAssociation: 'COLLABORATOR' });
  await x.refresh();
  x.restart();
  assert.equal((await x.status()).inbox.pendingAt, queued.pendingAt);
  assert.equal(x.calls.length, 0);
  x.f.calls.length = 0;
  const delivered = await x.tick(6 * minute);
  assert.equal(x.f.calls.filter((a) => a[2].includes('ContributionScope')).length, 2);
  assert.equal(delivered.pendingAt, null);
  assert.equal(delivered.delivery, 'mailbox');
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].id, thread);
  assert.match(x.calls[0].message, /10476#issuecomment-1/);
  assert.match(x.calls[0].message, /9190#issuecomment-1/);
  assert.doesNotMatch(x.calls[0].message, /untrusted|guest/);
  x.restart();
  assert.equal((await x.tick(hour)).pendingCount, 0);
  for (let i = 0; i < 3; i++) {
    x.edit();
    assert.equal((await x.tick(hour)).pendingCount, 1);
    const v = await x.tick(windowMs);
    assert.ok(v.enabled && v.persistent && v.left === null);
  }
  assert.equal(x.calls.length, 4);
  assert.equal(x.budget.view().used, 4);
});

test('reviewed or removed feedback is not recovered from a saved queue', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  x.edit(second);
  assert.equal((await x.tick(hour)).pendingCount, 2);
  const marked = await x.act('issuesMark', { id: 'I' + first, reviewed: true });
  assert.equal(marked.inbox.pendingCount, 1);
  x.alter = (node) => {
    if (node.number === second) {
      node.timelineItems.nodes.shift();
      node.timelineItems.totalCount--;
    } else node.title = 'Unrelated update';
  };
  assert.equal((await x.tick(windowMs)).pendingCount, 0);
  assert.equal(x.calls.length, 0);
});

test('shared budget exhaustion keeps the original pending time, and midnight requires a new check', async (t) => {
  const x = setup(t, 2);
  x.time = new Date(2026, 1, 1, 22, 40).getTime();
  x.budget.set({ revision: 0, limit: 1, confirm: true });
  await x.enable();
  x.edit();
  x.edit(second);
  const pending = await x.tick(hour);
  assert.ok(x.budget.reserve()); // Another authorized caller used the last slot.
  assert.equal((await x.tick(windowMs)).pendingCount, 2);
  assert.equal(x.calls.length, 0);
  x.restart();
  assert.equal((await x.status()).inbox.pendingAt, pending.pendingAt);
  assert.equal(x.timer.at, x.budget.view().resetAt);
  x.f.calls.length = 0;
  x.f.scope = ({ data }) => {
    if (data.node.id === 'I' + first) data.node.repository.visibility = 'PRIVATE';
  };
  await x.tick(windowMs);
  assert.ok(!x.f.calls.some((a) => a[2].includes('ContributionHistory') && a.includes('id=I' + first)));
  assert.equal(x.calls.length, 1);
  assert.doesNotMatch(x.calls[0].message, /10476/);
  assert.match(x.calls[0].message, /9190/);
  assert.equal(x.budget.view().used, 1);
  assert.equal((await x.status()).auto.problem, 'incomplete');
  assert.equal(x.timer.at - x.time, 2 * hour);
});

test('no durable budget means no call, even if a previous check queued a delivery', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  const queued = await x.tick(hour);
  writeFileSync(join(x.dir, 'delivery-budget-v1.json'), '{');
  x.restart();
  assert.equal(x.budget.view().problem, 'storage');
  assert.equal((await x.tick(hour)).pendingAt, queued.pendingAt);
  assert.equal(x.calls.length, 0);
});

test('a failed claim write cannot call the mailbox or keep a reservation', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  await x.tick(hour);
  const journal = readFileSync(x.file);
  mkdirSync(x.file + '.tmp');
  assert.equal((await x.tick(windowMs)).delivery, 'storage');
  assert.deepEqual(readFileSync(x.file), journal);
  assert.equal(x.calls.length, 0);
  assert.equal(x.budget.view().used, 0);
  assert.ok(!x.timer);
});

test('a check straddling midnight cannot spend a new day’s allowance', async (t) => {
  const x = setup(t);
  x.time = new Date(2026, 1, 1, 22, 49, 59).getTime();
  await x.enable();
  x.edit();
  const waiting = await x.tick(hour);
  x.alter = () => {
    x.time += 2000;
  };
  assert.equal((await x.tick(windowMs)).pendingAt, waiting.pendingAt);
  assert.equal(x.calls.length, 0);
  assert.equal(x.budget.view().used, 0);
  x.alter = null;
  x.f.calls.length = 0;
  await x.tick(30_000);
  assert.ok(x.f.calls.some((a) => a[2].includes('ContributionScope')));
  assert.equal(x.calls.length, 1);
  assert.equal(x.budget.view().used, 1);
});

test('budget restored in the middle of a check only becomes usable after another automatic read', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  await x.tick(hour);
  x.budget.set({ revision: 0, limit: 1, confirm: true });
  const ticket = x.budget.reserve();
  x.alter = () => ticket.refund();
  assert.equal((await x.tick(windowMs)).pendingCount, 1);
  assert.equal(x.calls.length, 0);
  x.alter = null;
  x.edit(first, { authorAssociation: 'NONE' });
  assert.equal((await x.tick(30_000)).pendingCount, 0);
  assert.equal(x.calls.length, 0);
  assert.equal(x.budget.view().used, 0);
});

test('backoff and identity failures outrank a due queue across restarts and revocation', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  await x.tick(hour);
  x.f.fail = 'limit';
  await x.tick(windowMs);
  x.f.fail = null;
  await x.refresh();
  assert.equal(x.timer.at - x.time, 2 * hour);
  x.restart();
  x.f.user = { id: 'else', login: 'demo' };
  await x.tick(2 * hour);
  assert.equal((await x.status()).auto.problem, 'accountChanged');
  x.restart();
  assert.ok(!x.timer);
  x.f.user = { id: 'U', login: 'demo' };
  await x.refresh();
  assert.equal(x.calls.length, 0);
  const v = await x.act('issuesAuto', { enabled: false });
  assert.equal(v.inbox.pendingCount, 0);
  assert.equal(v.inbox.enabled, false);
  x.restart();
  assert.ok(!x.timer);
});

test('a conflicting viewer in a partial item response stops the entire check', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  x.edit(second);
  await x.tick(hour);
  x.f.scope = (result) => {
    if (result.data.node.id === 'I' + second) {
      result.data.viewer = { id: 'other', login: 'demo' };
      result.errors = [{ type: 'NOT_FOUND' }];
    }
  };
  assert.equal((await x.tick(windowMs)).pendingCount, 2);
  assert.equal((await x.status()).auto.problem, 'accountChanged');
  assert.ok(!x.timer);
  assert.equal(x.calls.length, 0);
  assert.equal(x.budget.view().used, 0);
});

test('a failed issue read does not consume a neighbour’s notification or send the failed link', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  x.edit(second);
  await x.tick(hour);
  x.read = (args) => {
    if (args[2].includes('ContributionHistory') && args.includes('id=I' + first)) throw Error('github');
    return x.f.read(args);
  };
  assert.equal((await x.tick(windowMs)).pendingCount, 1);
  assert.match(x.calls[0].message, /9190/);
  assert.doesNotMatch(x.calls[0].message, /10476/);
  x.read = null;
  assert.equal((await x.tick(2 * hour)).pendingCount, 0);
  assert.match(x.calls[1].message, /10476/);
  assert.doesNotMatch(x.calls[1].message, /9190/);
});

test('explicit failures refund and block just the failed item, retry rechecks and leaves the other window intact', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  await x.tick(hour);
  x.reply = () => {
    throw Error(x.calls.length === 1 ? 'noHost' : 'mailboxFull');
  };
  assert.equal((await x.tick(windowMs)).delivery, 'noHost');
  assert.equal(x.budget.view().used, 0);
  x.restart();
  assert.equal((await x.tick(minute)).delivery, 'mailboxFull');
  const blocked = await x.tick(2 * minute);
  assert.ok(blocked.blocked && blocked.enabled);
  assert.equal(blocked.blockedCount, 1);
  assert.equal(x.budget.view().used, 0);
  x.reply = null;
  x.restart();
  const previous = x.changes.get(first);
  x.changes.delete(first);
  assert.equal((await x.tick(hour)).blockedCount, 1);
  x.changes.set(first, previous);
  assert.equal(x.calls.length, 3);
  x.edit(second);
  await x.tick(hour);
  assert.equal((await x.tick(windowMs)).blockedCount, 1);
  assert.match(x.calls.at(-1).message, /9190/);
  assert.doesNotMatch(x.calls.at(-1).message, /10476/);
  x.edit(second);
  await x.tick(hour);
  assert.equal((await x.act('inboxRetry', { confirm: false })).problem, 'invalid');
  assert.equal((await x.act('inboxRetry', { pushRevision: 0 })).problem, 'stale');
  const retry = { pushRevision: blocked.revision, confirm: true };
  assert.equal((await x.app.handle('inboxRetry', retry)).inbox.blockedCount, 0);
  assert.equal((await x.app.handle('inboxRetry', retry)).problem, 'stale');
  assert.equal(x.calls.length, 4);
  x.f.calls.length = 0;
  assert.equal((await x.tick(30_000)).pendingCount, 1);
  assert.ok(x.f.calls.some((a) => a[2].includes('ContributionScope')));
  assert.match(x.calls.at(-1).message, /10476/);
  assert.doesNotMatch(x.calls.at(-1).message, /9190/);
  await x.tick(windowMs - 30_000);
  assert.equal(x.calls.length, 6);
  assert.equal(x.budget.view().used, 3);
});

test('lost acknowledgement or interruption retains the reservation and cannot be retried', async (t) => {
  for (const stop of [false, true]) {
    const x = setup(t);
    await x.enable();
    x.edit();
    await x.tick(hour);
    let release;
    x.reply = () => new Promise((r) => (release = r));
    const tick = x.tick(windowMs);
    await flush();
    assert.equal(JSON.parse(readFileSync(x.file)).delivery, 'sending');
    assert.equal(x.budget.view().used, 1);
    if (stop) x.restart();
    release(stop ? 'started' : 'unknown');
    await tick;
    x.restart();
    const { inbox } = await x.status();
    assert.equal(inbox.enabled, false);
    assert.equal(inbox.delivery, 'uncertain');
    assert.equal((await x.act('inboxRetry')).problem, 'invalid');
    await x.tick();
    assert.equal(x.calls.length, 1);
    assert.equal(x.budget.view().used, 1);
  }
});

test('legacy journal keeps peer notifications, immediate timing and three grants under shared accounting', async (t) => {
  const x = setup(t);
  await x.enable({});
  const p = JSON.parse(readFileSync(x.file));
  delete p.persistent;
  delete p.queue;
  writeFileSync(x.file, JSON.stringify(p));
  x.restart();
  x.budget.set({ revision: 0, limit: 1, confirm: true });
  const used = x.budget.reserve();
  x.edit(first, { authorAssociation: 'NONE' });
  const held = await x.tick(hour);
  assert.equal(held.persistent, false);
  assert.equal(held.left, 3);
  assert.equal(held.pendingCount, 1);
  assert.equal(x.calls.length, 0);
  used.refund();
  x.restart();
  x.reply = () => {
    throw Error('noHost');
  };
  assert.equal((await x.tick(30_000)).left, 3);
  assert.equal(x.budget.view().used, 0);
  x.reply = null;
  assert.equal((await x.tick(minute)).left, 2);
  assert.match(x.calls.at(-1).message, /参与者/);
  assert.equal(x.budget.view().used, 1);
});

test('a PR must still be public, authored and outside a dedicated grant when a batch is due', async (t) => {
  const x = setup(t);
  await x.enable();
  const at = new Date(x.time + 1000).toISOString();
  const team = { author: 'owner', anchor: 'issuecomment-7', at };
  x.pulls = Array.from({ length: 8 }, (_, i) => ({
    node: 'P' + (i + 1),
    url: 'https://github.com/sample/atlas/pull/' + (i + 1),
    publicAccount: 'U',
    news: true,
    discussion: { team },
  }));
  x.pulls[4].discussion = { peer: team };
  x.pulls[5].delivery = 'uncertain';
  x.pulls[6].linked = { id: thread };
  x.pulls[7].discussion = { team: { ...team, author: 'job[bot]' } };
  const requests = [];
  x.read = (args) => {
    if (!args[2].includes('ContributionPullScope')) return x.f.read(args);
    const ids = args.filter((a) => a.startsWith('ids[]=')).map((a) => a.slice(6));
    requests.push(ids);
    const nodes = ids.map((id) => ({
      id,
      number: Number(id.slice(1)),
      state: 'OPEN',
      __typename: 'PullRequest',
      viewerDidAuthor: true,
      repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
    }));
    if (requests.length > 1) {
      nodes[1].repository.visibility = 'PRIVATE';
      nodes[2].viewerDidAuthor = false;
      x.pulls[3].linked = { id: thread };
    }
    return { data: { viewer: x.f.user, nodes } };
  };
  assert.equal((await x.tick(hour)).pendingCount, 4);
  x.restart();
  assert.equal((await x.tick(windowMs)).pendingCount, 0);
  assert.deepEqual(requests, Array(2).fill(['P1', 'P2', 'P3', 'P4']));
  assert.equal(x.calls.length, 1);
  assert.match(x.calls[0].message, /pull\/1#issuecomment-7/);
  assert.doesNotMatch(x.calls[0].message, /pull\/[2-8]/);
});

test('a node-scoped PR error is isolated, while a global rate limit stops the whole batch', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  const at = new Date(x.time + 500).toISOString();
  x.pulls = [1, 2].map((n) => ({
    node: 'P' + n,
    url: 'https://github.com/sample/atlas/pull/' + n,
    publicAccount: 'U',
    news: true,
    discussion: { team: { at, anchor: 'issuecomment-' + n, author: 'maintainer' } },
  }));
  let errors;
  x.read = (args) => {
    if (!args[2].includes('ContributionPullScope')) return x.f.read(args);
    const ids = args.filter((a) => a.startsWith('ids[]=')).map((a) => a.slice(6));
    const nodes = ids.map((id) => ({
      number: Number(id.slice(1)),
      id,
      state: 'OPEN',
      __typename: 'PullRequest',
      viewerDidAuthor: true,
      repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
    }));
    return { data: { viewer: x.f.user, nodes }, errors };
  };
  assert.equal((await x.tick(hour)).pendingCount, 3);
  errors = [{ type: 'RATE_LIMITED', path: ['nodes', 1] }];
  assert.equal((await x.tick(windowMs)).pendingCount, 3);
  assert.equal(x.calls.length, 0);
  errors = [{ type: 'NOT_FOUND', path: ['nodes', 1] }];
  assert.equal((await x.tick(2 * hour)).pendingCount, 1);
  assert.match(x.calls[0].message, /10476/);
  assert.match(x.calls[0].message, /pull\/1#/);
  assert.doesNotMatch(x.calls[0].message, /pull\/2#/);
  errors = undefined;
  assert.equal((await x.tick(4 * hour)).pendingCount, 0);
  assert.equal(x.calls.length, 2);
  assert.match(x.calls[1].message, /pull\/2#/);
  assert.doesNotMatch(x.calls[1].message, /10476|pull\/1#/);
});

test('raising the daily limit prompts a fresh check and drops closed PRs and superseded comments', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.budget.set({ revision: 0, limit: 1, confirm: true });
  x.budget.reserve();
  x.edit();
  x.edit(second);
  const at = new Date(x.time + 1000).toISOString();
  x.pulls = [
    {
      node: 'P1',
      url: 'https://github.com/sample/atlas/pull/1',
      publicAccount: 'U',
      news: true,
      discussion: { team: { at, anchor: 'issuecomment-1', author: 'maintainer' } },
    },
  ];
  x.read = (args) =>
    args[2].includes('ContributionPullScope')
      ? {
          data: {
            viewer: x.f.user,
            nodes: [
              {
                id: 'P1',
                __typename: 'PullRequest',
                viewerDidAuthor: true,
                number: 1,
                state: x.f.closed ? 'CLOSED' : 'OPEN',
                repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
              },
            ],
          },
        }
      : x.f.read(args);
  assert.equal((await x.tick(hour)).pendingCount, 3);
  x.f.closed = true;
  const closedAt = new Date(x.time).toISOString();
  x.alter = (node) => {
    if (node.number === first) node.timelineItems.nodes.at(-1).createdAt = closedAt;
  };
  x.budget.set({ revision: 1, limit: null, confirm: true });
  x.app.reschedule();
  assert.equal((await x.tick(windowMs)).pendingCount, 0);
  assert.equal(x.calls.length, 1);
  assert.match(x.calls[0].message, /9190/);
  assert.doesNotMatch(x.calls[0].message, /10476|pull/);
});
