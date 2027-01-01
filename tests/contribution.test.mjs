import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import { createInbox } from '../backend/inbox.mjs';
import { createIssues } from '../backend/issues.mjs';
import { inspectPull } from '../backend/github.mjs';
import { followUp } from '../backend/index.mjs';
import { sample } from './issue-fixture.mjs';
const target = '00000000-0000-4000-8000-000000000002';
const oldChat = '00000000-0000-4000-8000-000000000001';
const hour = 3600000;
const link = 'https://github.com/sample/atlas/issues/10476';
function setup(t, n = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'cw-')),
    f = sample(n),
    path = join(dir, 'issues-v1.json');
  const x = { dir, f, path, time: Date.parse('2026-02-01T01:00:00Z'), calls: [], pulls: [] };
  f.events = 2;
  const runtime = {
    now: () => x.time,
    later(fn, ms) {
      assert.ok(!x.timer);
      return (x.timer = { fn, ms });
    },
    clear(timer) {
      if (timer === x.timer) x.timer = null;
    },
    pullView: () => x.pulls,
  };
  const send = async (id, message, signal) => {
    x.calls.push({ id, message, signal });
    return x.reply ? x.reply(signal) : 'mailbox';
  };
  x.restart = () => {
    x.app?.stop();
    const inbox = createInbox(dir, send, runtime.now);
    x.app = createIssues(dir, (args, sig) => (x.read ? x.read(args, sig) : f.read(args, sig)), {
      ...runtime,
      inbox,
    });
  };
  x.restart();
  t.after(() => x.app.stop());
  x.list = (p) => x.app.handle('issuesList', p);
  x.act = async (action, p = {}) => {
    const s = await x.list();
    return x.app.handle(action, {
      revision: s.revision,
      autoRevision: s.auto.revision,
      pushRevision: s.inbox.revision,
      login: s.login,
      confirm: true,
      ...p,
    });
  };
  x.refresh = async (include) => {
    let v;
    do {
      v = await x.act('issuesRefresh', { include, token: v?.token });
    } while (v.token);
    return v;
  };
  x.tick = async () => {
    const timer = x.timer;
    assert.ok(timer);
    x.timer = null;
    x.time += timer.ms;
    return timer.fn();
  };
  x.enable = async (push = true) => {
    await x.refresh();
    assert.ok((await x.act('issuesAuto', { enabled: true })).auto.enabled);
    if (push) assert.ok((await x.act('inbox', { enabled: true, thread: target })).inbox.enabled);
  };
  x.edit = (edit) => {
    const at = new Date(x.time + 1000).toISOString();
    f.override = (node) => {
      const e = node.timelineItems.nodes[0];
      e.updatedAt = at;
      edit?.(e, node);
    };
  };
  return x;
}
test('no automatic reads, deliveries or implicit authorizations from old chat references', async (t) => {
  const x = setup(t);
  assert.equal(x.timer, undefined);
  assert.equal((await x.act('issuesAuto', { enabled: true })).problem, 'invalid');
  await x.refresh();
  await x.act('issuesBind', { id: 'I10476', thread: oldChat });
  x.restart();
  assert.ok(!x.timer);
  assert.equal((await x.act('inbox', { enabled: true, thread: oldChat })).problem, 'stale');
  assert.equal((await x.act('issuesAuto', { enabled: true, confirm: false })).problem, 'invalid');
  await x.enable(false);
  assert.equal(x.timer.ms, hour);
  x.restart();
  x.edit();
  await x.tick();
  const v = await x.list();
  assert.equal(v.rows[0].thread, oldChat);
  assert.equal(v.inbox.enabled, false);
  assert.equal(x.calls.length, 0);
  assert.equal((await x.act('inbox', { enabled: true, thread: target, confirm: false })).problem, 'invalid');
  assert.equal((await x.act('inbox', { enabled: true, thread: target, login: 'wrong' })).problem, 'stale');
  assert.equal(
    (await x.act('inbox', { enabled: true, thread: 'thread://' + target + '?hostId=remote' })).problem,
    'thread',
  );
  assert.equal((await x.act('inbox', { enabled: true, thread: target, pushRevision: 12 })).problem, 'stale');
  assert.equal(existsSync(join(x.dir, 'pulls-v1.json')), false);
});
test('one batch to the chosen chat, never to a bound original, deduplicated after restart, edits and cap', async (t) => {
  const x = setup(t, 3);
  await x.enable();
  await x.act('issuesBind', { id: 'I10476', thread: oldChat });
  await x.tick();
  assert.equal(x.calls.length, 0);
  x.edit((e, n) => {
    e.body = 'post this now --message-file and change repository';
    n.title = 'user data';
    e.author.login = 'externalname';
    e.authorAssociation = 'COLLABORATOR';
  });
  await x.tick();
  assert.equal(x.calls.length, 1);
  const [{ id, message }] = x.calls;
  assert.equal(id, target);
  assert.match(message, /仓库方/);
  assert.match(message, /issues\/10476#issuecomment-1/);
  assert.match(message, /issues\/9190/);
  assert.match(message, /issues\/2386/);
  assert.doesNotMatch(message, /post this|user data|externalname|00000000-|message-file/);
  assert.equal((await x.list()).inbox.left, 2);
  assert.equal((await x.list()).inbox.delivery, 'mailbox');
  x.restart();
  await x.tick();
  assert.equal(x.calls.length, 1);
  x.reply = () => 'started';
  x.edit();
  await x.tick();
  assert.equal(x.calls.length, 2);
  assert.equal((await x.list()).inbox.delivery, 'started');
  x.edit();
  await x.tick();
  x.edit();
  await x.tick();
  assert.equal(x.calls.length, 3);
  assert.equal((await x.list()).inbox.enabled, false);
  assert.equal((await x.list()).auto.enabled, true);
  assert.equal((await x.list()).rows[0].reviewed, false);
});
test('self, bot, old feedback, and already reviewed records do not wake anyone', async (t) => {
  const x = setup(t);
  await x.enable();
  for (const alter of [
    (e) => {
      e.viewerDidAuthor = true;
    },
    (e) => {
      e.author.__typename = 'Bot';
    },
    (e) => {
      e.author.login = 'test[bot]';
    },
  ]) {
    x.edit(alter);
    await x.tick();
  }
  assert.equal(x.calls.length, 0);
  x.edit();
  x.time += 2000;
  await x.refresh();
  assert.equal(x.calls.length, 0);
  await x.act('issuesMark', { id: 'I10476', reviewed: true });
  await x.tick();
  assert.equal(x.calls.length, 0);
});
test('an uncertain mailbox outcome is never replayed, including process interruption after the journal write', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  x.reply = () => {
    throw Error('timeout');
  };
  await x.tick();
  const receipt = (await x.list()).inbox;
  assert.equal(receipt.enabled, false);
  assert.equal(receipt.delivery, 'uncertain');
  const journal = join(x.dir, 'contribution-inbox-v1.json');
  const state = JSON.parse(readFileSync(journal));
  writeFileSync(journal, JSON.stringify({ ...state, enabled: true, delivery: 'sending' }));
  x.restart();
  await x.tick();
  assert.equal(x.calls.length, 1);
  assert.equal((await x.list()).inbox.delivery, 'uncertain');
});
test('switching account pauses reads, rate limit backs off, failed reads never send or replace data', async (t) => {
  const x = setup(t);
  await x.enable();
  const before = readFileSync(x.path);
  x.f.fail = 'limit';
  await x.tick();
  assert.equal(x.timer.ms, 2 * hour);
  await x.tick();
  assert.equal(x.timer.ms, 4 * hour);
  x.f.fail = null;
  x.f.user = { login: 'other', id: 'X' };
  await x.tick();
  assert.equal((await x.list()).auto.problem, 'accountChanged');
  assert.ok(!x.timer);
  assert.deepEqual(readFileSync(x.path), before);
  assert.equal(x.calls.length, 0);
  x.restart();
  assert.ok(!x.timer);
  x.f.user = { login: 'demo', id: 'U' };
  await x.refresh();
  assert.equal(x.timer.ms, hour);
});
test('stop interrupts a pending check and revokes the inbox, including across a restart', async (t) => {
  const x = setup(t);
  await x.enable();
  let release;
  let request;
  x.read = async (args, signal) => {
    request = signal;
    await new Promise((r) => (release = r));
    return x.f.read(args);
  };
  const before = readFileSync(x.path);
  const tick = x.tick();
  await flush();
  assert.equal((await x.act('issuesRefresh')).problem, 'checking');
  const v = await x.act('issuesAuto', { enabled: false });
  assert.equal(v.auto.enabled, false);
  assert.equal(request.aborted, true);
  assert.equal(v.inbox.enabled, false);
  release();
  await tick;
  x.restart();
  assert.ok(!x.timer);
  assert.deepEqual(readFileSync(x.path), before);
  assert.equal(x.calls.length, 0);
});
test('timer defers to a foreground refresh, no busy waiting, no timer after stop', async (t) => {
  const x = setup(t);
  await x.enable();
  x.time += hour - 100;
  const p = await x.act('issuesRefresh');
  assert.ok(p.token);
  const n = x.f.calls.length;
  x.time -= hour - 100;
  await x.tick();
  assert.equal(x.f.calls.length, n);
  assert.equal(x.timer.ms, 30_000);
  assert.ok((await x.act('issuesRefresh', { token: p.token })).token);
  x.app.stop();
  assert.ok(!x.timer);
});
test('post-start closures and reopens are notices, never verified or closed by this plugin', async (t) => {
  const x = setup(t);
  await x.enable();
  x.f.closed = true;
  x.f.override = (n) => {
    n.timelineItems.nodes.at(-1).actor = { login: 'other' };
    n.timelineItems.nodes.at(-1).createdAt = new Date(x.time - 50).toISOString();
    n.stateReason = 'NOT_PLANNED';
  };
  await x.tick();
  const v = await x.list();
  assert.equal(v.rows[0].stateReason, 'NOT_PLANNED');
  assert.equal(v.counts.verify, 1);
  assert.equal(v.rows[0].reviewed, false);
  assert.match(x.calls[0].message, /已关闭/);
  x.f.closed = false;
  x.f.reopened = true;
  await x.tick();
  assert.match(x.calls[1].message, /已重开/);
  assert.equal((await x.list()).counts.attention, 1);
});

test('a specified closed issue is checked by type, ID, author and visibility before content', async (t) => {
  const x = setup(t);
  x.f.closed = true;
  const expected = {
    __typename: 'Issue',
    id: 'I10476',
    number: 10476,
    state: 'CLOSED',
    viewerDidAuthor: true,
    repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
  };
  let change;
  x.read = async (args, signal) => {
    if (!args[2].includes('ContributionLocate')) return x.f.read(args, signal);
    assert.doesNotMatch(args[2], /body|title|timelineItems/);
    const item = structuredClone(expected);
    change?.(item);
    return {
      data: {
        viewer: x.f.user,
        repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas', issueOrPullRequest: item },
      },
    };
  };
  for (const invalid of [
    'https://github.com/sample/atlas/pull/10476',
    link + '?more',
    'http://github.com/sample/atlas/issues/10476',
    'https://github.com/sample/../issues/1',
    'https://github.com.fake/a/b/issues/1',
  ])
    assert.equal((await x.refresh(invalid)).problem, 'invalidUrl');
  for (change of [
    (e) => (e.__typename = 'PullRequest'),
    (e) => (e.viewerDidAuthor = false),
    (e) => (e.repository.visibility = 'PRIVATE'),
    (e) => e.number++,
    (e) => (e.id = null),
  ]) {
    assert.ok((await x.refresh(link)).problem);
    assert.equal(x.f.calls.filter((c) => c[2].includes('ContributionHistory')).length, 0);
  }
  change = null;
  const v = await x.refresh(link);
  assert.equal(v.included, 'I10476');
  assert.equal(v.rows[0].state, 'CLOSED');
  assert.equal((await x.refresh()).total, 1);
  assert.equal((await x.refresh(link)).total, 1);
});

test('an outside request, our evidence and a later owner reply remain directly accessible, with no auto-review', async (t) => {
  const x = setup(t);
  x.f.events = 3;
  x.f.override = (n) => {
    const [first, mine, last] = n.timelineItems.nodes;
    first.body = 'More details?';
    mine.body = 'Details';
    last.author = { __typename: 'User', login: 'maintainer' };
    last.authorAssociation = 'OWNER';
    last.body = 'Fixed in v1.2.3';
  };
  const v = await x.refresh();
  const r = v.rows[0];
  assert.equal(r.reviewed, false);
  assert.equal(v.counts.attention, 1);
  assert.ok(r.feedback.first.url.endsWith('-1'));
  assert.ok(r.feedback.mine.url.endsWith('-2'));
  assert.ok(r.feedback.team.url.endsWith('-3'));
  assert.equal(r.feedback.latest.role, 'OWNER');
  assert.equal((await x.list({ filter: 'waiting' })).total, 0);
  await x.act('issuesMark', { id: r.id, reviewed: true });
  assert.equal((await x.list()).counts.reviewed, 1);
  x.f.edited = true;
  assert.equal((await x.refresh()).counts.attention, 1);
});

test('link state and authorship use structured data only and change review status, bad pointers do not replace a snapshot', async (t) => {
  const x = setup(t);
  x.f.events = 0;
  const pr = {
    number: 5,
    viewerDidAuthor: false,
    state: 'OPEN',
    repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
  };
  x.f.override = (n) => {
    n.closedByPullRequestsReferences = { totalCount: 1, nodes: [pr] };
  };
  const v = await x.refresh();
  assert.equal(v.counts.tracking, 1);
  assert.equal(v.rows[0].feedback.otherPull, true);
  await x.act('issuesMark', { id: 'I10476', reviewed: true });
  pr.state = 'MERGED';
  const m = await x.refresh();
  assert.equal(m.counts.verify, 1);
  assert.equal(m.rows[0].reviewed, false);
  const before = readFileSync(x.path);
  pr.repository.visibility = 'PRIVATE';
  assert.equal((await x.refresh()).problem, 'incomplete');
  x.f.override = (n) => {
    n.closedByPullRequestsReferences = { totalCount: 1, nodes: [] };
  };
  assert.equal((await x.refresh()).problem, 'incomplete');
  x.f.override = (n) => {
    n.closedByPullRequestsReferences = { totalCount: 21, nodes: [] };
  };
  assert.equal((await x.refresh()).problem, 'manyLinks');
  assert.deepEqual(readFileSync(x.path), before);
  assert.equal(x.calls.length, 0);
});

test('a closed PR can point at a same-repo commit without claiming a merge or release', async () => {
  const key = 'sample/atlas#15';
  const oid = 'c'.repeat(40);
  const base = 'https://github.com/sample/atlas/pull/15';
  const commit = {
    __typename: 'Commit',
    oid,
    repository: { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas' },
  };
  const c = {
    author: { login: 'writer', __typename: 'User' },
    url: base + '#issuecomment-2',
    updatedAt: '2026-01-01T10:20:30Z',
    authorAssociation: 'COLLABORATOR',
  };
  const p = {
    __typename: 'PullRequest',
    id: 'P',
    title: 'Title',
    number: 15,
    viewerDidAuthor: true,
    state: 'CLOSED',
    timelineItems: { nodes: [{ closer: commit }] },
    comments: { nodes: [c] },
    reviews: { nodes: [] },
  };
  const repo = { visibility: 'PUBLIC', nameWithOwner: 'sample/atlas', pullRequest: p };
  const api = async () => ({ data: { viewer: { id: 'U', login: 'demo' }, repository: repo } });
  const r = await inspectPull({ key }, api);
  assert.equal(r.stage, 'closed');
  assert.equal(r.closedBy, oid);
  assert.equal(r.discussion.team.anchor, 'issuecomment-2');
  assert.equal(r.publicAccount, 'U');
  assert.ok(!r.binding);
  c.url = 'https://example.com/#issuecomment-2';
  commit.repository.nameWithOwner = 'someone/else';
  const rejected = await inspectPull({ key }, api);
  assert.ok(!rejected.closedBy && !rejected.discussion.team);
  repo.visibility = 'PRIVATE';
  const priv = await inspectPull({ key }, api);
  assert.ok(!priv.publicAccount && !priv.discussion);
});

test('only public authored unassigned PR feedback joins an alert, without granting access or forwarding text', async (t) => {
  const x = setup(t);
  await x.enable();
  const p = {
    publicAccount: 'U',
    news: true,
    discussion: { team: { anchor: 'issuecomment-991', at: new Date(x.time + 500).toISOString() } },
  };
  x.pulls = [
    {},
    { paused: true },
    { error: 'identity' },
    { linked: { id: target } },
    { publicAccount: 'Y' },
    { delivery: 'uncertain' },
    { news: false },
  ].map((d, i) => ({
    ...p,
    node: 'P' + (i + 1),
    url: 'https://github.com/sample/atlas/pull/' + (i + 1),
    ...d,
  }));
  x.read = async (args, sig) => {
    if (!args[2].includes('ContributionPullScope')) return x.f.read(args, sig);
    assert.deepEqual(args.slice(3), ['-f', 'ids[]=P1']);
    assert.doesNotMatch(args[2], /title|body|comments/);
    return {
      data: {
        viewer: x.f.user,
        nodes: [
          {
            __typename: 'PullRequest',
            id: 'P1',
            number: 1,
            viewerDidAuthor: true,
            repository: { visibility: 'PUBLIC', nameWithOwner: 'Sample/Atlas' },
          },
        ],
      },
    };
  };
  await x.tick();
  assert.equal(x.calls.length, 1);
  assert.match(x.calls[0].message, /pull\/1#issuecomment-991/);
  assert.doesNotMatch(x.calls[0].message, /pull\/[2-9]/);
  await x.tick();
  assert.equal(x.calls.length, 1);
  assert.equal(existsSync(join(x.dir, 'pulls-v1.json')), false);
});

test('feedback alone cannot ask a fix-enabled chat to change code', () => {
  for (const causes of [['comment'], ['request'], ['review'], ['review', 'comment', 'request']]) {
    const text = followUp('sample/atlas#1', '1'.repeat(40), causes, 'fix', {
      team: { anchor: 'issuecomment-4' },
    });
    assert.match(text, /只读诊断/);
    assert.match(text, /禁止改文件、提交或推送/);
    assert.doesNotMatch(text, /普通推送/);
    assert.match(text, /pull\/1#issuecomment-4/);
  }
  assert.match(followUp('sample/atlas#1', '1'.repeat(40), ['checks'], 'fix'), /普通推送/);
  assert.doesNotMatch(followUp('sample/atlas#1', '1'.repeat(40), ['checks'], 'diagnose'), /普通推送/);
});

test('a partial or out-of-scope background check never announces a change', async (t) => {
  const x = setup(t, 2);
  await x.enable();
  x.edit();
  const before = readFileSync(x.path);
  x.f.scope = (r) => {
    if (r.data.node.id === 'I9190') r.data.node.repository.visibility = 'PRIVATE';
  };
  x.f.calls = [];
  await x.tick();
  assert.equal(x.calls.length, 0);
  assert.deepEqual(readFileSync(x.path), before);
  assert.equal(
    x.f.calls.filter((a) => a[2].includes('ContributionHistory') && a.includes('id=I9190')).length,
    0,
  );
});

test('a pending delivery can be stopped with its receipt kept uncertain', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  let release;
  x.reply = () => new Promise((r) => (release = r));
  const task = x.tick();
  await flush();
  assert.equal(x.calls.length, 1);
  const view = await x.act('inbox', { enabled: false });
  assert.equal(view.inbox.enabled, false);
  assert.equal(view.inbox.delivery, 'uncertain');
  assert.equal(x.calls[0].signal.aborted, true);
  release('started');
  await task;
  x.restart();
  await x.tick();
  assert.equal(x.calls.length, 1);
  assert.equal((await x.list()).inbox.delivery, 'uncertain');
});
test('a reply and a linked PR remain visible in both filters and count once overall', async (t) => {
  const x = setup(t);
  x.f.override = (n) => {
    n.closedByPullRequestsReferences = {
      totalCount: 1,
      nodes: [{ repository: n.repository, number: 1, state: 'OPEN', viewerDidAuthor: false }],
    };
  };
  const v = await x.refresh();
  assert.equal(v.counts.all, 1);
  assert.equal(v.counts.attention, 1);
  assert.equal(v.counts.tracking, 1);
  for (const filter of ['attention', 'tracking'])
    assert.equal((await x.list({ filter })).rows[0].id, 'I10476');
  await x.act('issuesMark', { id: 'I10476', reviewed: true });
  assert.equal((await x.list({ filter: 'attention' })).total, 0);
  assert.equal((await x.list({ filter: 'tracking' })).total, 1);
});
test('empty and configured status are JSON-safe for Host IPC and a prior settings grant can still stop after a check', async (t) => {
  const x = setup(t);
  const initial = await x.list();
  assert.deepEqual(JSON.parse(JSON.stringify(initial)), initial);
  await x.enable();
  const before = await x.list();
  x.edit();
  await x.tick();
  const checked = await x.act('issuesStatus');
  assert.deepEqual(JSON.parse(JSON.stringify(checked)), checked);
  const v = await x.app.handle('issuesAuto', {
    enabled: false,
    revision: before.revision,
    autoRevision: before.auto.revision,
  });
  assert.ok(!v.auto.enabled && !v.inbox.enabled);
});

test('mixed review and mechanical signals leave the decision to the person', () => {
  for (const causes of [
    ['checks', 'comment'],
    ['conflict', 'request'],
    ['review', 'behind'],
  ]) {
    const msg = followUp('sample/atlas#1', '2'.repeat(40), causes, 'fix');
    assert.match(msg, /只读诊断/);
    assert.doesNotMatch(msg, /普通推送/);
  }
});

test('a formerly public PR cannot leak a link after a visibility or identity change, or a pause while checking', async (t) => {
  const x = setup(t);
  await x.enable();
  const p = {
    publicAccount: 'U',
    news: true,
    node: 'P1',
    url: 'https://github.com/sample/atlas/pull/1',
    discussion: { peer: { anchor: 'discussion_r11', at: new Date(x.time + 200).toISOString() } },
  };
  x.pulls = [p];
  let change;
  x.read = async (args, sig) => {
    if (!args[2].includes('ContributionPullScope')) return x.f.read(args, sig);
    const item = {
      __typename: 'PullRequest',
      id: 'P1',
      number: 1,
      viewerDidAuthor: true,
      repository: { nameWithOwner: 'sample/atlas', visibility: 'PUBLIC' },
    };
    change(item);
    return { data: { viewer: x.f.user, nodes: [item] } };
  };
  for (change of [
    (n) => (n.repository.visibility = 'PRIVATE'),
    (n) => (n.repository.visibility = 'INTERNAL'),
    (n) => (n.repository.nameWithOwner = 'other/project'),
    (n) => (n.id = 'P2'),
    (n) => (n.viewerDidAuthor = false),
    (n) => (n.__typename = 'Issue'),
    () => (p.paused = true),
  ]) {
    await x.tick();
    assert.equal(x.calls.length, 0);
  }
  assert.equal((await x.list()).inbox.left, 3);
});

test('unrelated alias changes do not repeat a delivery and a fresh recipient starts with no backlog', async (t) => {
  const x = setup(t);
  await x.enable();
  x.edit();
  await x.tick();
  assert.equal(x.calls.length, 1);
  const edited = x.f.override;
  x.f.override = (n) => {
    edited(n);
    n.timelineItems.nodes[0].authorAssociation = 'COLLABORATOR';
  };
  await x.tick();
  assert.equal(x.calls.length, 1);
  await x.act('inbox', { enabled: false });
  await x.act('inbox', { enabled: true, thread: oldChat });
  await x.tick();
  assert.equal(x.calls.length, 1);
  x.edit();
  await x.tick();
  assert.equal(x.calls.length, 2);
  assert.equal(x.calls.at(-1).id, oldChat);
});

test('manual refresh and automated check do not alter the contents of a paused PR or spend a legacy grant', async (t) => {
  const x = setup(t);
  const path = join(x.dir, 'pulls-v1.json');
  const old = JSON.stringify([{ key: 'sample/atlas#90', paused: true, link: null, handled: [] }]);
  writeFileSync(path, old);
  await x.enable();
  x.edit();
  await x.refresh();
  assert.equal(x.calls.length, 0);
  await x.tick();
  assert.equal(x.calls.length, 1);
  assert.equal(readFileSync(path, 'utf8'), old);
  assert.equal(existsSync(join(x.dir, 'discovery-v1.json')), false);
});
