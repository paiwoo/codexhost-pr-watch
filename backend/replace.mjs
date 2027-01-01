import { renameSync } from 'node:fs';
// Windows may briefly lock the destination. Never unlink it or replay the operation that produced the data.
export function replaceFile(from, to, rename = renameSync, windows = process.platform === 'win32') {
  for (let i = 0; ; i++) {
    try {
      return rename(from, to);
    } catch (e) {
      if (!windows || i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4 * 2 ** i);
    }
  }
}
