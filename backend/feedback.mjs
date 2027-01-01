// Keep evidence, not an inferred decision. Users decide what the messages mean.
const roles = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
export const isTeam = (role) => roles.has(role);
export const buckets = ['attention', 'tracking', 'verify', 'waiting', 'reviewed'];
const time = (e) => Date.parse(e.updated || e.at);
function pointer(e) {
  return e ? { url: e.url, author: e.author, role: e.role, at: e.updated || e.at } : null;
}
export function feedback(row) {
  let first,
    team,
    peer,
    mine,
    bot,
    missing = false;
  for (const e of row.events) {
    if (e.missing) {
      missing = true;
      continue;
    }
    if (e.kind !== 'IssueComment') continue;
    if (e.bot) {
      bot = true;
      continue;
    }
    if (e.mine) {
      mine = e;
      continue;
    }
    first ??= e;
    if (isTeam(e.role) && (!team || time(e) >= time(team))) team = e;
    if (!peer || time(e) >= time(peer)) peer = e;
  }
  const links = row.pulls || [];
  const active = links.filter((p) => p.state === 'OPEN');
  const reopened = row.events.some((e) => !e.missing && e.kind === 'ReopenedEvent');
  // A discussion and a linked PR can be relevant at the same time.
  const filters = {
    attention: !row.reviewed && (!!peer || missing || reopened),
    tracking: links.length > 0,
    verify: !row.reviewed && (row.state === 'CLOSED' || (links.length > 0 && !active.length)),
    waiting: !row.reviewed && !peer && !missing && !reopened && row.state === 'OPEN' && !links.length,
    reviewed: !!row.reviewed,
  };
  return {
    filters,
    first: pointer(first),
    latest: pointer(peer),
    team: pointer(team),
    mine: pointer(mine),
    onlyBots: !peer && !!bot,
    missing,
    otherPull: active.some((p) => !p.mine),
  };
}
