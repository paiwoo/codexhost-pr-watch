// A small, content-free status can be shown outside the settings page.
export function followStatus(budget, tracker, issues, now = Date.now()) {
  const { rows, discovery } = tracker;
  const { auto, inbox, checked, counts } = issues;
  const problems = new Set();
  const errors = [
    budget.problem,
    issues.problem,
    auto?.problem,
    discovery.error,
    ...rows.filter((r) => !r.paused && !r.done).map((r) => r.error),
  ];
  if (tracker.storageError || inbox?.delivery === 'storage' || errors.includes('storage'))
    problems.add('storage');
  if (errors.some((e) => ['login', 'identity', 'accountChanged', 'noGh'].includes(e)))
    problems.add('account');
  if (inbox?.delivery === 'uncertain' || rows.some((r) => r.delivery === 'uncertain'))
    problems.add('uncertain');
  if (inbox?.blocked || rows.some((r) => r.blocked)) problems.add('blocked');
  if (rows.some((r) => r.delivery === 'access' && !r.paused && !r.done)) problems.add('account');
  if (discovery.error === 'full') problems.add('full');
  if (
    errors.some((e) => e && !['storage', 'login', 'identity', 'accountChanged', 'noGh', 'full'].includes(e))
  )
    problems.add('sync');
  const late = (at, minutes) => at && now - at > minutes * 60_000;
  if (
    (discovery.enabled && !discovery.error && late(discovery.lastCheck || discovery.since, 20)) ||
    (auto?.enabled && !auto.problem && late(auto.next, 15)) ||
    rows.some((r) => !r.paused && !r.done && late(r.nextCheck, 10))
  )
    problems.add('stale');
  if (
    (!inbox?.enabled && inbox?.left === 0 && ['started', 'mailbox'].includes(inbox.delivery)) ||
    rows.some((r) => r.exhausted && !r.paused && !r.done)
  )
    problems.add('exhausted');
  const pending = rows.filter((r) => r.pendingAt != null).length + (inbox?.pendingCount ?? 0);
  const linked = rows.filter((r) => r.linked).length;
  const grants = linked + Number(!!inbox?.enabled) + discovery.rules.length;
  if (budget.limit !== null && budget.used >= budget.limit && (grants || pending)) problems.add('budget');
  return {
    budget,
    pending,
    grants,
    longTerm:
      rows.filter((r) => r.linked?.persistent).length +
      Number(!!inbox?.enabled && !!inbox?.persistent) +
      discovery.rules.filter((r) => r.persistent).length,
    lastSentAt: rows.reduce((time, r) => Math.max(time, r.sentAt || 0), inbox?.at || 0) || null,
    problems: [...problems],
    catchUp: counts?.attention ?? 0,
    lastCheck:
      rows.reduce(
        (time, r) => Math.max(time, r.lastCheck || 0),
        Math.max(checked || 0, discovery.lastCheck || 0),
      ) || null,
  };
}
