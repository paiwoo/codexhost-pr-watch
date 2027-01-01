import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCommands } from '../backend/commands.mjs';

test('only an explicit mailbox rejection is eligible for retry', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-'));
  const data = join(dir, 'host-extension-data', 'pr-watch');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(dir, process.platform === 'win32' ? 'codexhost.exe' : 'codexhost'), '', { mode: 0o700 });
  const old = process.env.PATH;
  let response;
  // Exercise the real command adapter without ever launching a process.
  const stub = t.mock.method(childProcess, 'execFile', (file, args, opts, callback) => {
    queueMicrotask(() => callback(...response));
    return { stdin: { on() {}, end() {} } };
  });
  t.after(() => {
    process.env.PATH = old;
    stub.mock.restore();
    syncBuiltinESMExports();
  });
  process.env.PATH = dir;
  syncBuiltinESMExports();
  const id = '00000000-0000-4000-8000-000000000003';
  const send = () => createCommands(data).notify(id, 'synthetic', new AbortController().signal);
  const full = JSON.stringify({ error: { code: 'MAILBOX_FULL' } });
  response = [{ code: 1 }, '', full];
  await assert.rejects(send(), /mailboxFull/);
  for (response of [
    [{ code: 1, killed: true }, '', full],
    [{ code: 2 }, '', full],
    [{ code: 1 }, '', 'MAILBOX_FULL'],
    [null, '{}', full],
    [null, JSON.stringify({ threadId: 'other', delivery: 'mailbox' }), ''],
  ])
    await assert.rejects(send(), /uncertain/);
  response = [null, JSON.stringify({ threadId: id, delivery: 'mailbox' }), ''];
  assert.equal(await send(), 'mailbox');
});
