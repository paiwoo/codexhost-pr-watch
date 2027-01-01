import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBudget } from '../backend/budget.mjs';
import { followStatus } from '../backend/status.mjs';
import { activate } from '../backend/index.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'daily-test-'));
test('PRs and reminders share the final slot, survive a restart and reset at local midnight', async () => {
  const data = folder();
  let now = new Date(2026, 11, 31, 23, 59, 59, 999).getTime();
  const b = createBudget(data, () => now);
  for (let n = 0; n < 19; n++) assert.ok(b.reserve());
  const [pr, inbox] = await Promise.all([0, 1].map(async () => b.reserve()));
  assert.ok(pr);
  assert.equal(inbox, null);
  assert.equal(createBudget(data, () => now).reserve(), null);
  assert.equal(b.view().resetAt, now + 1);
  now++;
  const slot = b.reserve();
  pr.refund();
  assert.equal(b.view().used, 1);
  slot.refund();
  slot.refund();
  assert.equal(b.view().used, 0);
  assert.equal(createBudget(data, () => now).view().used, 0);
});
test('no default authorization, explicit shared settings, unlimited still counts, stale settings fail', async () => {
  const dataDir = folder(),
    handlers = {};
  const stop = activate({
    dataDir,
    handle: (name, fn) => {
      handlers[name] = fn;
    },
  });
  try {
    const s = await handlers.followStatus();
    assert.equal(s.grants, 0);
    assert.equal(s.budget.limit, 20);
    assert.deepEqual(s.problems, []);
    const change = (params) => handlers.setDaily({ revision: 0, limit: null, ...params });
    assert.equal((await change()).problem, 'invalid');
    for (const limit of [0, -1, 1.5, '20', 1000])
      assert.equal((await change({ confirm: true, limit })).problem, 'invalid');
    assert.equal((await change({ confirm: true })).budget.limit, null);
    assert.equal((await change({ confirm: true, limit: 10 })).problem, 'stale');
  } finally {
    stop();
  }
  const b = createBudget(dataDir);
  for (let i = 0; i < 24; i++) assert.ok(b.reserve());
  b.set({ limit: 20, revision: 1, confirm: true });
  assert.equal(b.view().used, 24);
  assert.equal(b.reserve(), null);
});
test('bad storage cannot enable sends or be overwritten by changing the daily limit', () => {
  const data = folder();
  createBudget(data).reserve();
  const file = join(data, readdirSync(data)[0]);
  writeFileSync(file, '{');
  const b = createBudget(data);
  assert.equal(b.view().problem, 'storage');
  assert.equal(b.reserve(), null);
  assert.throws(() => b.set({ limit: null, revision: 0, confirm: true }), /storage/);
  assert.equal(readFileSync(file, 'utf8'), '{');
});
test('the widget receives only counts, times and causes, including stalled checks and older grants', () => {
  const status = followStatus(
    { limit: 1, used: 1 },
    {
      discovery: { rules: [], enabled: true, since: 1 },
      rows: [
        {
          linked: { persistent: true, id: 'private' },
          pendingAt: 20,
          delivery: 'uncertain',
          title: 'private',
        },
      ],
    },
    { inbox: { enabled: false, left: 0, delivery: 'started' }, counts: { attention: 2 } },
    3600000,
  );
  assert.equal(status.catchUp, 2);
  assert.equal(status.pending, 1);
  assert.equal(status.longTerm, 1);
  assert.deepEqual(status.problems, ['uncertain', 'stale', 'exhausted', 'budget']);
  assert.doesNotMatch(JSON.stringify(status), /private/);
});

test('upgrading a spent three-batch inbox reports the stop without restoring permission', async () => {
  const dataDir = folder();
  const path = join(dataDir, 'contribution-inbox-v1.json');
  const legacy = JSON.stringify({
    enabled: false,
    left: 0,
    delivery: 'started',
    at: 100,
    thread: '00000000-0000-4000-8000-000000000001',
    revision: 1,
  });
  writeFileSync(path, legacy);
  const methods = {};
  const stop = activate({
    dataDir,
    handle: (name, fn) => {
      methods[name] = fn;
    },
  });
  try {
    for (const status of [
      await methods.followStatus(),
      await methods.setDaily({ limit: null, revision: 0, confirm: true }),
    ]) {
      assert.equal(status.longTerm, 0);
      assert.equal(status.grants, 0);
      assert.deepEqual(status.problems, ['exhausted']);
      assert.equal(status.lastSentAt, 100);
    }
    assert.equal(readFileSync(path, 'utf8'), legacy);
  } finally {
    stop();
  }
});
