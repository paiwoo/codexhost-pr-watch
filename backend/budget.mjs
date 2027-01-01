import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from './replace.mjs';

// One backend owns both delivery paths. Reserve synchronously before either path can await IPC.
const validLimit = (n) => n === null || (Number.isInteger(n) && n >= 1 && n <= 999);
function localDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function nextDay(ms) {
  const d = new Date(ms);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function createBudget(folder, now = Date.now) {
  const file = join(folder, 'delivery-budget-v1.json');
  let state = { day: localDay(now()), used: 0, limit: 20, revision: 0 };
  let problem = null;
  try {
    if (existsSync(file)) {
      const p = JSON.parse(readFileSync(file, 'utf8'));
      if (
        !validLimit(p.limit) ||
        !Number.isSafeInteger(p.day) ||
        !Number.isFinite(nextDay(p.day)) ||
        !Number.isSafeInteger(p.used) ||
        p.used < 0 ||
        !Number.isSafeInteger(p.revision) ||
        p.revision < 0
      )
        throw Error('storage');
      state = p;
    }
  } catch {
    problem = 'storage';
  }
  function update(p) {
    if (problem) return false;
    try {
      writeFileSync(file + '.tmp', JSON.stringify(p), { mode: 0o600 });
      replaceFile(file + '.tmp', file);
      state = p;
      return true;
    } catch {
      problem = 'storage';
      return false;
    }
  }
  function today() {
    const day = localDay(now());
    // Never replenish a second time on a backwards clock correction.
    if (day > state.day) state = { ...state, day, used: 0 };
    return state;
  }
  return {
    view() {
      const { limit, used, day, revision } = today();
      return { limit, used, revision, resetAt: nextDay(day), problem };
    },
    set(p) {
      if (p?.confirm !== true || !validLimit(p.limit)) throw Error('invalid');
      if (p.revision !== state.revision) throw Error('stale');
      if (!update({ ...today(), limit: p.limit, revision: state.revision + 1 })) throw Error('storage');
    },
    reserve() {
      const { day, used, limit } = today();
      if ((limit !== null && used >= limit) || !update({ ...state, used: used + 1 })) return null;
      let returned = false;
      return {
        refund() {
          if (returned || today().day !== day) return;
          returned = true;
          update({ ...state, used: state.used - 1 });
        },
      };
    },
  };
}
