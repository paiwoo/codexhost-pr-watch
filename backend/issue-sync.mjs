import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from './replace.mjs';

const hour = 3_600_000;
const stopOn = new Set(['accountChanged', 'login', 'noGh', 'large', 'budget', 'storage']);
const empty = { enabled: false, revision: 0, next: null, failures: 0, problem: null };

// No timer, account association or network calls until a user opts in after a manual read.
export function createSync(folder, { account, run, cancel, occupied, inboxDue }, runtime = {}) {
  const { now = Date.now, later = setTimeout, clear = clearTimeout } = runtime;
  const file = join(folder, 'issues-auto-v1.json');
  let plan = { ...empty },
    timer,
    scheduled = null,
    running = false,
    stopped = false;
  function disarm() {
    if (timer !== undefined) clear(timer);
    timer = undefined;
    scheduled = null;
  }
  function arm() {
    disarm();
    if (!stopped && plan.enabled && plan.next != null) {
      // Keep the regular check on disk. Only a healthy sync for this account can wake earlier.
      const due = !plan.problem && !plan.failures && plan.account === account() ? inboxDue?.() : null;
      scheduled = due == null ? plan.next : Math.min(plan.next, due);
      // A restart never triggers an immediate burst or replays skipped hours.
      const wait = scheduled - now();
      const delay = due === scheduled && wait > 0 ? wait : Math.max(30_000, wait);
      timer = later(tick, Math.min(12 * hour, delay));
      timer?.unref?.();
    }
  }
  function save(update, settings = false) {
    if (stopped) return false;
    disarm();
    // Revision identifies the user's grant, not each hourly check. Stop stays usable mid-check.
    const next = { ...update, revision: plan.revision + Number(settings) };
    try {
      writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      replaceFile(file + '.tmp', file);
      plan = next;
      arm();
      return true;
    } catch {
      // Never claim the on-disk setting changed. Do not schedule work in this process.
      plan = { ...plan, next: null, problem: 'storage' };
      return false;
    }
  }
  function completed(problem) {
    if (stopped || !plan.enabled) return;
    const failures = problem ? Math.min(4, plan.failures + 1) : 0;
    const next = stopOn.has(problem) ? null : now() + hour * Math.min(12, 2 ** failures);
    save({ ...plan, next, failures, problem: problem || null });
  }
  async function tick() {
    if (stopped || !plan.enabled || running || plan.next == null) return;
    if (plan.account !== account()) return completed('accountChanged');
    if (now() < scheduled || occupied()) {
      arm();
      return;
    }
    const start = plan;
    running = true;
    try {
      const outcome = await run();
      if (start === plan) completed(outcome?.problem);
    } catch {
      if (start === plan) completed('github');
    } finally {
      running = false;
    }
  }
  try {
    if (existsSync(file)) {
      const p = JSON.parse(readFileSync(file, 'utf8'));
      if (
        typeof p.enabled !== 'boolean' ||
        !Number.isSafeInteger(p.revision) ||
        p.revision < 1 ||
        !Number.isInteger(p.failures) ||
        p.failures < 0 ||
        p.failures > 4 ||
        (p.next !== null && (!Number.isSafeInteger(p.next) || p.next <= 0)) ||
        (p.enabled && (typeof p.account !== 'string' || !p.account))
      )
        throw Error('storage');
      plan = p;
      if (plan.enabled && plan.account !== account())
        plan = { ...plan, next: null, problem: 'accountChanged' };
      arm();
    }
  } catch {
    plan = { ...empty, next: null, problem: 'storage' };
  }
  return {
    view() {
      const { enabled, revision, next, problem } = plan;
      return { enabled, revision, next: scheduled ?? next, problem, running: running && enabled };
    },
    reschedule() {
      if (!running) arm();
    },
    set(p) {
      if (p.autoRevision !== plan.revision) throw Error('stale');
      if (typeof p.enabled !== 'boolean' || (p.enabled && (!account() || p.confirm !== true)))
        throw Error('invalid');
      if (p.enabled && plan.enabled) throw Error('stale');
      if (!p.enabled) cancel();
      if (
        !save(p.enabled ? { ...empty, enabled: true, account: account(), next: now() + hour } : empty, true)
      )
        throw Error('storage');
    },
    manual(problem) {
      if (plan.account !== account()) return;
      // A foreground read cannot shorten an outstanding automatic backoff.
      if (!problem && plan.failures && plan.next > now()) return;
      completed(problem);
    },
    stop() {
      stopped = true;
      disarm();
      cancel();
    },
  };
}
