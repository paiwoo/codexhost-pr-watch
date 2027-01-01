import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTracker } from '../backend/index.mjs';
import { createIssues } from '../backend/issues.mjs';
import { sample } from './issue-fixture.mjs';
test('existing 0.3 pull and authorization survive issue reads, review and restart without delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-')),
    file = join(dir, 'pulls-v1.json'),
    thread = '00000000-0000-4000-8000-000000000001';
  const old = JSON.stringify([
    {
      key: 'sample/atlas#2378',
      handled: [],
      news: false,
      paused: false,
      nextCheck: Date.now() + 3600000,
      link: { id: thread, mode: 'fix', left: 2 },
    },
  ]);
  writeFileSync(file, old);
  let calls = 0;
  const reject = () => {
    calls++;
    throw Error('unexpected');
  };
  const tracker = createTracker({ dataDir: dir }, { github: reject, notify: reject });
  try {
    const f = sample(),
      x = createIssues(dir, f.read);
    let r;
    do {
      r = await x.handle('issuesRefresh', { token: r?.token, revision: 0 });
    } while (r.token);
    assert.equal(r.total, 4);
    assert.deepEqual(
      r.rows.map((r) => r.number),
      [10476, 9190, 2386, 2396],
    );
    assert.ok(r.rows.every((r) => !r.link && !r.thread));
    await x.handle('issuesMark', { id: 'I10476', reviewed: true, revision: r.revision });
    x.stop();
    assert.ok((await createIssues(dir, f.read).handle('issuesList')).rows[0].reviewed);
    tracker.tick();
    assert.equal(tracker.view().rows[0].linked.left, 2);
    assert.equal(readFileSync(file, 'utf8'), old);
    assert.equal(calls, 0);
  } finally {
    tracker.stop();
  }
});
test('account change during pagination never commits', async () => {
  const f = sample(),
    x = createIssues(mkdtempSync(join(tmpdir(), 'switch-')), f.read);
  let token;
  for (let i = 0; i < 3; i++) token = (await x.handle('issuesRefresh', { token, revision: 0 })).token;
  f.user = { id: 'X', login: 'other' };
  assert.equal((await x.handle('issuesRefresh', { token, revision: 0 })).problem, 'accountChanged');
  assert.equal((await x.handle('issuesList')).total, 0);
});
