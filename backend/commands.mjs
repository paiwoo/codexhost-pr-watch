// All executable names and verbs are fixed. No shell, GitHub writes or user-supplied executable paths.
import { execFile } from 'node:child_process';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

const windows = process.platform === 'win32';
const localId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function threadId(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  const id =
    s.match(/^thread:\/\/([^/?#]+)\?hostId=local$/)?.[1] ??
    s.match(/^codex:\/\/threads\/([^/?#]+)$/)?.[1] ??
    s;
  if (!localId.test(id)) throw new Error('thread');
  return id.toLowerCase();
}

async function locate(name, root) {
  const binary = windows ? name + '.exe' : name;
  const dirs = (process.env.PATH || '').split(delimiter).filter((p) => isAbsolute(p));
  const candidates = dirs.map((dir) => join(dir, binary));
  if (name === 'codexhost') {
    const suffix = join(
      'node_modules',
      '@codexhost',
      `cli-${process.platform}-${process.arch}`,
      'bin',
      binary,
    );
    // Standalone npm prefixes on Windows normally expose a .cmd shim, not an .exe on PATH.
    candidates.unshift(join(dirname(root), suffix));
    if (windows) for (const dir of dirs) candidates.push(join(dir, suffix));
  }
  for (const candidate of new Set(candidates)) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* Continue to the next installation. */
    }
  }
  throw new Error(name === 'gh' ? 'noGh' : 'noHost');
}

export function createCommands(dataDir) {
  const hostRoot = resolve(dataDir, '..', '..');
  async function execute(name, args, signal, input = '') {
    const exe = await locate(name, hostRoot);
    signal.throwIfAborted();
    // Keep the Host CLI on the local profile. It can use its own normal discovery or fail closed.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/(?:^|_)CODEXHOST_|^CODEX_THREAD_ID$/i.test(key) &&
          (name === 'gh' || !/^(?:GITHUB|GH)_/i.test(key)),
      ),
    );
    if (name === 'gh') Object.assign(env, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' });
    // npm launcher builds depend on the Node binary already running the extension backend.
    else Object.assign(env, { CODEXHOST_DATA_DIR: hostRoot, CODEXHOST_CLI_NODE_PATH: process.execPath });
    return new Promise((accept, reject) => {
      const child = execFile(
        exe,
        args,
        {
          cwd: dataDir,
          env,
          signal,
          windowsHide: true,
          shell: false,
          timeout: 18000,
          maxBuffer: 2 * 1024 * 1024,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          if (err) {
            let reason = name === 'gh' ? 'github' : 'uncertain';
            if (name === 'gh') {
              if (/auth login|not logged|requires authentication|HTTP 401/i.test(stderr)) reason = 'login';
              else if (/rate limit|HTTP 429/i.test(stderr)) reason = 'limit';
              else if (/could not resolve|HTTP 404/i.test(stderr)) reason = 'notFound';
            } else if (err.code === 1 && !signal.aborted && !err.killed) {
              // Only an explicit rejection before enqueueing is safe to retry.
              try {
                if (JSON.parse(stderr)?.error?.code === 'MAILBOX_FULL') reason = 'mailboxFull';
              } catch { /* Missing or malformed receipt remains uncertain. */ }
            }
            reject(new Error(reason));
            return;
          }
          try {
            accept(JSON.parse(stdout));
          } catch {
            reject(new Error(name === 'gh' ? 'github' : 'uncertain'));
          }
        },
      );
      child.stdin.on('error', () => {});
      child.stdin.end(input, 'utf8');
    });
  }
  return {
    github: (args, signal) => execute('gh', ['api', '--hostname', 'github.com', ...args], signal),
    async notify(id, text, signal) {
      if (
        !isAbsolute(dataDir) ||
        basename(dirname(dataDir)) !== 'host-extension-data' ||
        basename(dataDir) !== 'pr-watch'
      )
        throw new Error('noHost');
      const to = threadId(id);
      const result = await execute(
        'codexhost',
        [
          'thread',
          'send',
          to,
          '--message-file',
          '-',
          '--mailbox',
          'true',
          '--watch',
          'false',
          '--format',
          'json',
        ],
        signal,
        text,
      );
      if (result?.threadId !== to || !['started', 'mailbox'].includes(result.delivery))
        throw new Error('uncertain');
      return result.delivery;
    },
  };
}
