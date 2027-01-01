import { replaceFile } from './replace.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parsePull } from './github.mjs';
import { threadId } from './commands.mjs';

const minute = 60000;
const interval = 5 * minute;
const overlap = 30 * minute;
const query = `query PRWatchNew($q:String!, $after:String) {
  viewer { id login }
  search(type:ISSUE,query:$q,first:25,after:$after) {
    pageInfo { hasNextPage endCursor }
    nodes { __typename ... on PullRequest { id number createdAt state viewerDidAuthor repository { nameWithOwner visibility } } }
  }
}`;

// Keep the opt-in independent from the existing list so upgrades don't change old watches.
export function createDiscovery({ folder, api, clock, has, room, add, storageFailed }) {
  const file = join(folder, 'discovery-v1.json');
  let config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  if (
    config &&
    (!config.account ||
      !config.login ||
      !Number.isSafeInteger(config.since) ||
      !Number.isSafeInteger(config.after) ||
      config.after < config.since ||
      !Array.isArray(config.dismissed))
  ) {
    throw new Error('storage');
  }
  if (config) {
    config.rules ??= [];
    if (
      !Array.isArray(config.rules) ||
      config.rules.some(
        (r) =>
          !r.id ||
          !r.label ||
          !/^[a-f0-9]{64}$/.test(r.scope) ||
          !Number.isSafeInteger(r.since) ||
          r.since < config.since ||
          !['diagnose', 'fix'].includes(r.mode) ||
          (r.persistent !== undefined && typeof r.persistent !== 'boolean') ||
          (r.persistent && r.mode !== 'diagnose') ||
          threadId(r.thread) !== r.thread,
      )
    )
      throw new Error('storage');
  }
  let running = null,
    error = null,
    next = 0;

  function save() {
    try {
      writeFileSync(file + '.tmp', JSON.stringify(config), { mode: 0o600 });
      replaceFile(file + '.tmp', file);
    } catch {
      storageFailed();
      throw new Error('storage');
    }
  }

  function view() {
    return {
      enabled: !!config,
      checking: !!running,
      since: config?.since ?? null,
      login: config?.login ?? null,
      lastCheck: config?.lastCheck ?? null,
      rules: config?.rules.map((rule) => ({ ...rule })) ?? [],
      error: error ?? (config && !room() ? 'full' : null),
    };
  }

  async function collect(task, state) {
    const started = clock();
    const boundary = new Date(state.after).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const args = [
      'graphql',
      '-f',
      `query=${query}`,
      '-f',
      `q=is:pr is:open author:@me created:>${boundary} is:public sort:created-asc`,
    ];
    let cursor;
    try {
      for (let page = 0; page < 40; page++) {
        const response = await api(cursor ? [...args, '-f', `after=${cursor}`] : args, task.signal);
        if (task.signal.aborted || state !== config) return;
        const { viewer, search } = response?.data ?? {};
        if (
          response?.errors?.length ||
          !viewer?.id ||
          !viewer.login ||
          !Array.isArray(search?.nodes) ||
          typeof search.pageInfo?.hasNextPage !== 'boolean'
        )
          throw new Error('github');
        if (state.account && viewer.id !== state.account) throw new Error('accountChanged');
        state.account = viewer.id;
        state.login = viewer.login;
        for (const pr of search.nodes) {
          const created = Date.parse(pr?.createdAt);
          if (
            pr?.__typename !== 'PullRequest' ||
            pr.viewerDidAuthor !== true ||
            pr.state !== 'OPEN' ||
            pr.repository?.visibility !== 'PUBLIC' ||
            !Number.isFinite(created) ||
            created <= state.after ||
            !pr.repository?.nameWithOwner
          )
            continue;
          const { key } = parsePull(`${pr.repository.nameWithOwner}#${pr.number}`);
          if (has(key) || state.dismissed.some((entry) => entry.key === key)) continue;
          if (!room()) throw new Error('full');
          const candidate =
            pr.id && state.rules.some((rule) => created > rule.since) ? { node: pr.id, created } : null;
          add(key, candidate);
        }
        if (!search.pageInfo.hasNextPage) {
          // Recheck recent creations in case GitHub's search index was behind on the previous poll.
          state.after = Math.max(state.after, started - overlap);
          state.dismissed = state.dismissed.filter((entry) => entry.at >= state.after);
          state.lastCheck = clock();
          next = state.lastCheck + interval;
          error = null;
          save();
          return;
        }
        const end = search.pageInfo.endCursor;
        if (!end || end === cursor) throw new Error('github');
        cursor = end;
      }
      throw new Error('github');
    } catch (err) {
      if (task.signal.aborted || state !== config) return;
      if (!state.account) config = null;
      // Full is derived from live capacity. Resume at the same cursor when archival frees a slot.
      if (err.message === 'full') {
        error = null;
        next = 0;
        save();
        return;
      }
      error = ['login', 'limit', 'noGh', 'accountChanged', 'storage'].includes(err.message)
        ? err.message
        : 'github';
      next = clock() + (error === 'limit' ? 60 * minute : interval);
      if (config && error !== 'storage') save();
    } finally {
      if (running === task) running = null;
    }
  }
  function tick() {
    if (!config || running || clock() < next || (!room() && config.account)) return;
    running = new AbortController();
    void collect(running, config).catch(storageFailed);
  }
  function stop() {
    running?.abort();
    running = null;
  }
  function toggle(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('invalid');
    if (enabled === !!config) return;
    stop();
    error = null;
    next = 0;
    if (!enabled) {
      config = null;
      save();
      return;
    }
    if (!room()) throw new Error('full');
    const since = clock();
    config = { since, after: since, dismissed: [], rules: [] };
    tick();
  }
  function route(scope, link) {
    if (
      !config?.account ||
      error ||
      (link.persistent && link.mode !== 'diagnose') ||
      scope.account !== config.account ||
      config.rules.some((r) => r.scope === scope.id)
    )
      throw new Error('access');
    config.rules.push({
      id: randomUUID(),
      scope: scope.id,
      label: scope.label,
      thread: link.id,
      mode: link.mode,
      ...(link.persistent ? { persistent: true } : {}),
      since: clock(),
    });
    save();
  }
  function unroute(id) {
    if (!config?.rules.some((rule) => rule.id === id)) throw new Error('missing');
    config.rules = config.rules.filter((rule) => rule.id !== id);
    save();
  }
  function match(scope) {
    if (!scope || scope.account !== config?.account) return null;
    return config.rules.find((rule) => rule.scope === scope.id) ?? null;
  }
  function dismiss(key) {
    if (!config) return;
    if (!config.dismissed.some((entry) => entry.key === key)) config.dismissed.push({ key, at: clock() });
    if (config.account) save();
  }
  return { view, toggle, tick, dismiss, route, unroute, match, stop };
}
