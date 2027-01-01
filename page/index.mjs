import { en, zh } from './strings.mjs';

const shapes = {
  branch:
    'M6 8v8M9 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM18 16V9q0-4-4-4h-2m3-3-3 3 3 3',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M6 18 18 6',
  down: 'M6 9l6 6 6-6',
  open: 'M8 16 19 5M9 5h10v10',
  refresh: 'M20 10a8 8 0 1 0-.8 6M20 4v6h-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  merge:
    'M6 8v8M9 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 15a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM8 7c1 5 3 8 7 8',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',
  alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6m0 3v.2',
  talk: 'M5 4h14q2 0 2 2v10q0 2-2 2h-9l-5 3v-3q-2 0-2-2V6q0-2 2-2ZM8 9h8m-8 4h5',
  tag: 'M3 4h9l9 9-8 8-10-10ZM8 8v.2',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4l12 8-12 8Z',
};
const icon = (name) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${shapes[name]}"/></svg>`;
const escape = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const isRelease = (row) => ['merged', 'released', 'unverified'].includes(row.stage);
const rejected = (row) => ['noHost', 'mailboxFull'].includes(row.delivery);
const warning = (row) => rejected(row) || ['uncertain', 'access', 'storage'].includes(row.delivery);
const ongoing = (grant) => grant?.mode === 'diagnose' && grant.persistent === true;
const canLink = (row) =>
  row.canLink && !row.linked && !row.done && !row.paused && !row.error && !isRelease(row) &&
  row.stage !== 'draft' && row.stage !== 'closed' && row.delivery !== 'sending' && !!row.head && !!row.target;
const needsAction = (row) =>
  !row.paused && !row.done &&
  (row.error || row.news || row.stage === 'action' || warning(row) || row.pendingAt != null || row.blocked || row.exhausted);
const pageSize = 12;
const filters = {
  all: (r) => !r.done,
  action: needsAction,
  merged: (r) => isRelease(r) && !r.done,
  finished: (r) => r.done,
};

import { mountIssues } from './issues.mjs';
import { mountDaily } from './daily.mjs';
export function mount(root, api) {
  const wrap = document.createElement('div');
  wrap.className = 'prw cw';
  wrap.dataset.theme = api.colorScheme;
  wrap.innerHTML =
    '<h2></h2><nav><button aria-pressed="true"></button><button aria-pressed="false"></button></nav><div class="cw-pr"></div><div class="cw-issues" hidden></div>';
  const [pr, issues] = wrap.querySelectorAll('button');
  const a = wrap.querySelector('.cw-pr'),
    b = wrap.querySelector('.cw-issues');
  function locale(l) {
    const cn = l.startsWith('zh');
    wrap.querySelector('h2').textContent = cn ? '贡献跟进' : 'Contribution Watch';
    pr.textContent = cn ? 'PR 跟进' : 'PR Watch';
    issues.textContent = cn ? 'Issue 跟进' : 'Issue Watch';
  }
  locale(api.locale);
  root.append(wrap);
  const off = api.onLocaleChange(locale),
    theme = api.onColorSchemeChange((s) => (wrap.dataset.theme = s));
  const stop = mountPulls(a, api),
    issue = mountIssues(b, api, escape);
  const stopDaily = mountDaily(wrap, api, () => { issues.focus(); openIssues('attention'); });
  pr.onclick = () => {
    issue.leave();
    a.hidden = false;
    b.hidden = true;
    pr.setAttribute('aria-pressed', 'true');
    issues.setAttribute('aria-pressed', 'false');
  };
  issues.onclick = () => openIssues();
  function openIssues(filter) {
    a.hidden = true;
    b.hidden = false;
    pr.setAttribute('aria-pressed', 'false');
    issues.setAttribute('aria-pressed', 'true');
    issue.open(filter);
  }
  let ended = false;
  function dispose() {
    if (!ended) {
      ended = true;
      off();
      theme();
      stopDaily();
      stop();
      issue.dispose();
      wrap.remove();
    }
  }
  api.signal.addEventListener('abort', dispose, { once: true });
  return dispose;
}
function mountPulls(root, api) {
  const panel = document.createElement('section');
  panel.className = 'prw';
  const abort = new AbortController();
  const { signal } = abort;
  let strings = api.locale.startsWith('zh') ? zh : en;
  let data = { rows: [] },
    ready = false,
    pending = false,
    polling = false,
    revision = 0;
  let tab = 'all',
    expanded = '',
    editing = '',
    deleting = '',
    adding = false,
    error = '';
  let sessions = [];
  let archiveSearch = '',
    archiveStart = 0,
    addDraft = '';
  const drafts = new Map();
  // Rechecking a closed PR temporarily reserves a slot in case it reopens.
  const full = () => data.rows.filter((r) => !r.done || r.checking).length >= 20;
  const t = (key) => strings[key] ?? strings.unavailable;
  const capacityProblem = () => data.rows.filter(filters.all).length >= 20 ? 'full' : 'reserved';
  const grantLabel = (grant) => t(ongoing(grant) ? 'longTerm' : 'perPull');
  const time = (when) =>
    when != null
      ? new Date(when).toLocaleString(strings === zh ? 'zh-CN' : 'en-GB', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : t('never');
  function button(action, label, glyph, css = '') {
    return `<button type="button" class="${css}" data-action="${action}">${glyph ? icon(glyph) : ''}${label}</button>`;
  }
  function showDiscovery(current) {
    const toggle = panel.querySelector('[data-action=discovery]');
    if (!toggle || !current) return;
    const { enabled, login, since, lastCheck, error: problem } = current;
    toggle.setAttribute('aria-checked', String(enabled));
    toggle.disabled = !!data.storageError || (!enabled && full());
    const status = panel.querySelector('#prw-sync-detail');
    let detail = t('discoveryOff');
    if (enabled) {
      detail = login ? `@${login} · ${t('since')}${time(since)}${t('discoveryOn')}` : t('discoveryPending');
      if (lastCheck) detail += ` ${t('synced')}${time(lastCheck)}`;
      if (login && !current.rules?.length) detail += ` · ${t('defaultRead')}`;
    }
    if (problem) {
      const reason = problem === 'full' && full() ? capacityProblem() : problem;
      detail = `${t(enabled ? 'discoveryBlocked' : 'discoveryStopped')} ${t(reason)}`;
    }
    status.classList.toggle('prw-danger', !!problem);
    if (status.textContent !== detail) status.textContent = detail;
  }
  function rulesList() {
    const rules = data.discovery?.rules;
    if (!rules?.length) return '';
    return `<div class="prw-rules"><strong>${t('forNew')}</strong>
      ${rules
        .map(
          (rule) => `<div class="prw-rule">
        <div><bdi>${escape(rule.label)}</bdi>
        <p>${t(rule.mode)} · ${grantLabel(rule)} · ${t('since')}${time(rule.since)}</p>
        <p>${t('activeChat')} <code>${escape(rule.thread)}</code></p></div>
        <button type="button" data-action="unroute" data-rule="${escape(rule.id)}">${t('stopRule')}</button></div>`,
        )
        .join('')}
      <p>${t('ruleScope')} ${t('stopHint')}</p>
      ${rules.some((r) => !ongoing(r)) ? `<p>${t('ruleLimited')}</p>` : ''}</div>`;
  }
  function ruleForm(row) {
    if (
      !data.discovery?.enabled ||
      !data.discovery.login ||
      data.discovery.error ||
      data.storageError ||
      row.paused ||
      row.done ||
      !row.canLink ||
      !row.linked ||
      row.linked.inherited ||
      !row.scope ||
      row.error ||
      data.discovery.rules?.some((r) => r.scope === row.scope.id)
    )
      return '';
    return `<form class="prw-link prw-rule-form" data-form="route" data-key="${escape(row.key)}" data-head="${escape(row.head)}" data-target="${escape(row.target)}" data-scope="${escape(row.scope.id)}" data-thread="${escape(row.linked.id)}" data-mode="${escape(row.linked.mode)}" data-long="${ongoing(row.linked)}">
      <strong>${t('forNew')}</strong><p><bdi><code>${escape(row.scope.label)}</code></bdi></p>
      <p>${t('recipient')} · <code dir="ltr">${escape(row.linked.id)}</code></p>
      <p class="prw-follow">${t(row.linked.mode)} · ${grantLabel(row.linked)}</p>
      <p>${t('ruleScope')} ${t('futureLimit')}</p><p>${t('fees')}</p>
      <label class="prw-agree"><input type="checkbox" name="future" required>${t(row.linked.mode === 'fix' ? 'futureFix' : 'futureAnalysis')}</label>
      <div class="cw-pr-validation" role="alert"></div>
      <div class="prw-actions"><button type="submit" disabled>${t('enableRule')}</button></div>
    </form>`;
  }
  function badge(row) {
    const state = row.paused && !row.done
      ? 'paused'
      : row.error
        ? 'problem'
        : !row.stage
          ? 'checking'
          : row.news && !row.done && row.stage !== 'action'
            ? 'news'
            : row.stage;
    const glyph =
      {
        action: 'alert',
        problem: 'alert',
        news: 'talk',
        ready: 'check',
        released: 'tag',
        closed: 'x',
        merged: 'merge',
        paused: 'pause',
      }[state] ?? 'clock';
    return `<span class="prw-badge ${state}">${icon(glyph)}${t(state)}</span>`;
  }
  function summary(row) {
    if (row.error) return `<span class="prw-danger">${t(row.error)}</span>`;
    if (isRelease(row))
      return `${icon('tag')}${row.tag ? escape(row.tag) : t('untagged')} ${row.compared ? t(row.done ? 'included' : 'notYet') : ''}`;
    if (row.stage === 'closed') {
      if (!/^[a-f0-9]{40}$/.test(row.closedBy)) return t('closedInfo');
      const url = row.url.split('/pull/')[0] + '/commit/' + row.closedBy;
      return `${t('closedBy')} <a target="_blank" rel="noopener noreferrer" href="${escape(url)}">${row.closedBy.slice(0, 9)} ↗</a>`;
    }
    if (!row.stage) return '';
    const ci =
      { SUCCESS: 'passed', FAILURE: 'failed', ERROR: 'failed', PENDING: 'checking', EXPECTED: 'checking' }[
        row.ci
      ] ?? 'noChecks';
    const labels = [
      `<span class="${ci}">${icon(ci === 'passed' ? 'check' : ci === 'failed' ? 'alert' : 'clock')}${t(ci)}</span>`,
      `<span>${icon('talk')}${t('threads')} ${escape(row.unresolved ?? 0)}</span>`,
    ];
    if (row.conflict) labels.push(`<span class="failed">${t('conflict')}</span>`);
    if (row.behind) labels.push(`<span>${t('behind')}</span>`);
    if (row.requested) labels.push(`<span>${t('needsReview')}</span>`);
    if (!row.linked && !row.paused) {
      labels.push(`<span>${t(canLink(row) ? 'notLinked' : 'tracking')}</span>`);
    }
    return labels.join('');
  }
  function followStatus(row) {
    const labels = [];
    if (row.linked) {
      const limit = ongoing(row.linked)
        ? t('longTerm')
        : Number.isInteger(row.linked.left) ? `${t('remaining')} ${row.linked.left} / 3` : t('limited');
      labels.push(
        `<span class="prw-follow">${t(row.linked.mode)} · ${limit}${row.linked.inherited ? ' · ' + t('inherited') : ''}</span>`,
      );
    }
    if (row.exhausted) labels.push(`<span class="iw-new">${t('exhausted')}</span>`);
    if (row.pendingAt != null && row.delivery !== 'sending')
      labels.push(`<span class="iw-new">${icon('clock')}${t('pendingSince')} ${time(row.pendingAt)}</span>`);
    if (row.blocked) labels.push(`<span class="prw-danger">${t('blocked')}</span>`);
    if (['mailbox', 'started', 'sending'].includes(row.delivery)) {
      const label = { mailbox: 'followQueued', started: 'followStarted', sending: 'sending' }[row.delivery];
      labels.push(`<span>${t(label)}${row.sentAt != null ? ' · ' + time(row.sentAt) : ''}</span>`);
    }
    return labels.join('');
  }
  function recentOptions() {
    return sessions
      .map(
        (s, i) =>
          `<button type="button" data-action="select" data-index="${i}" title="${escape(s.id)}">${escape(s.harness)} · ${escape(s.title || s.id)}</button>`,
      )
      .join('');
  }
  function linkForm(row) {
    const saved = drafts.get(row.key);
    const draft = saved?.head === row.head && saved?.target === row.target ? saved : null;
    const fix = draft?.mode === 'fix';
    const long = draft?.persistent !== false;
    return `<form class="prw-link" data-form="link" data-head="${escape(row.head)}" data-target="${escape(row.target)}">
      <p><bdi>${escape(row.key)}</bdi> · ${t('source')} <bdi><code>${escape(row.target)}</code></bdi></p>
      <label>${t('connect')}<input name="thread" required autocomplete="off" maxlength="150" placeholder="${t('threadLabel')}" value="${escape(draft?.thread)}"></label>
      <div class="prw-sessions" aria-label="${t('recent')}">${recentOptions()}</div>
      <fieldset><legend>${t('mode')}</legend>
      ${['diagnose', 'fix'].map((mode, i) => `<label class="prw-choice"><input type="radio" name="mode" value="${mode}" ${Boolean(i) === fix ? 'checked' : ''}><span><strong>${t(mode)}</strong>${t(i ? 'fixCopy' : 'analyseCopy')}</span></label>`).join('')}</fieldset>
      <fieldset class="cw-grant-duration" ${fix ? 'hidden disabled' : ''}><legend>${t('duration')}</legend>
        <label><input type="radio" name="persistent" value="true" ${long ? 'checked' : ''}>${t('longTerm')}</label>
        <label><input type="radio" name="persistent" value="false" ${long ? '' : 'checked'}>${t('limited')}</label>
      </fieldset>
      <div class="cw-grant-preview">
        <p>${t('recipient')} · <bdi class="prw-chosen"></bdi></p>
        <p class="cw-grant-scope"></p><p>${t('fees')}</p>
      </div>
      <label class="prw-agree"><input name="agree" type="checkbox" required><span></span></label>
      <div class="cw-pr-validation" role="alert"></div>
      <div class="prw-actions"><button class="prw-primary" type="submit" disabled>${t(fix ? 'allow' : 'enable')}</button>${button('cancel', t('cancel'))}</div>
    </form>`;
  }
  function previewLink(form, reset = true) {
    const { thread, mode, persistent, agree } = form.elements;
    const fix = mode.value === 'fix';
    const duration = form.querySelector('.cw-grant-duration');
    duration.hidden = duration.disabled = fix;
    const long = !fix && persistent.value === 'true';
    const id = thread.value.trim();
    const session = sessions.find((s) => s.id === id);
    form.querySelector('.prw-chosen').textContent = id
      ? [session?.harness, session?.title, id].filter(Boolean).join(' · ')
      : t('chooseRecipient');
    form.querySelector('.cw-grant-scope').textContent = t(long ? 'longCopy' : 'consent');
    form.querySelector('.prw-agree span').textContent = t(fix ? 'ack' : long ? 'agreeLong' : 'agreeLimited');
    if (reset) agree.checked = false;
    const submit = form.querySelector('[type=submit]');
    submit.textContent = t(fix ? 'allow' : 'enable');
    submit.disabled = !id || !agree.checked || !!data.storageError;
    drafts.set(editing, {
      head: form.dataset.head,
      target: form.dataset.target,
      thread: thread.value,
      mode: mode.value,
      persistent: persistent.value === 'true',
    });
  }
  function details(row) {
    const linked = row.linked;
    // On a known rejection, sentAt can still belong to an earlier successful batch.
    const dated = ['sending', 'mailbox', 'started', 'uncertain'].includes(row.delivery);
    const receipt = [
      dated && row.sentAt != null && time(row.sentAt),
      (row.causes || []).map(t).join(' / '),
      row.delivery && t(row.delivery),
    ].filter(Boolean).join(' · ');
    return `<div class="prw-detail">
      <div class="prw-meta"><span>${t('last')} <b>${time(row.lastCheck)}</b></span>
      ${!row.done && !row.paused ? `<span>${t('next')} <b>${time(row.nextCheck)}</b></span>` : ''}
      ${row.head ? `<span>${t(isRelease(row) ? 'mergeCommit' : 'current')} <code>${escape((row.merged || row.head).slice(0, 9))}</code></span>` : ''}</div>
      ${isRelease(row) ? `<p>${row.mergedAt ? t('mergedAt') + ' ' + time(row.mergedAt) + ' · ' : ''}${t('versionHint')}</p>` : ''}
      ${linked ? `<p>${t('activeChat')} <code>${escape(linked.id)}</code></p>` : ''}
      ${linked && !ongoing(linked) ? `<p>${t('keepLimited')}</p>` : ''}
      ${linked ? `<p>${t('revokeHint')}</p>` : ''}
      ${row.exhausted ? `<p>${t('recheck')}</p>` : ''}
      ${row.delivery && row.delivery !== 'access' ? `<p>${t('notice')} · ${receipt}</p>` : ''}
      ${row.blocked ? `<p>${t('retryHint')}</p>` : row.pendingAt != null ? `<p>${t(linked && ongoing(linked) ? 'pendingHint' : 'dailyWait')}</p>` : ''}
      ${!row.done && !row.paused && !row.canLink && !row.error && !isRelease(row) ? `<p>${t('noAccess')}</p>` : ''}
      ${
        editing === row.key && canLink(row)
          ? linkForm(row)
          : `<div class="prw-actions">
      ${row.news ? button('seen', t('seen'), 'check') : ''}
      ${row.stage === 'closed' && !row.paused && !row.checking ? full()
        ? `<span>${t('needSlot')}</span>` : button('refresh', t('recheckClosed'), 'refresh') : ''}
      ${linked ? button('unlink', t('disconnect')) : canLink(row) ? button('configure', t('connect'), 'talk') : ''}
      ${row.done ? '' : row.paused ? button('resume', t('resume'), 'play') : button('pause', t('pause'), 'pause')}
      ${deleting === row.key ? `<span>${t('removeHint')}</span>${button('remove', t('confirmRemove'), null, 'prw-danger')}${button('cancel', t('cancel'))}` : button('delete', t('remove'), null, 'prw-remove')}
      </div>${ruleForm(row)}`
      }
    </div>`;
  }
  function discussion(row) {
    return ['team', 'peer', 'mine']
      .map((k) => {
        const item = row.discussion?.[k];
        if (!item || !/^(issuecomment-|pullrequestreview-|discussion_r)\d+$/.test(item.anchor)) return '';
        return (
          '<a target="_blank" rel="noopener noreferrer" href="' +
          escape(row.url + '#' + item.anchor) +
          '">' +
          t(k + 'Link') +
          ' @' +
          escape(item.author) +
          ' ↗</a>'
        );
      })
      .join('');
  }
  function card(row) {
    const open = expanded === row.key;
    const repo = row.key.split('#')[0];
    const retry = row.blocked && row.linked && !['sending', 'uncertain'].includes(row.delivery);
    const retrying = rejected(row) && row.linked && row.pendingAt != null && !row.blocked;
    return `<article tabindex="-1" data-key="${escape(row.key)}" class="prw-row ${open ? 'is-open' : ''}">
      <div class="prw-top"><a href="${escape(row.url)}" target="_blank" rel="noopener noreferrer" title="${t('remote')}">${icon('branch')}${escape(repo)} <b>#${escape(row.key.split('#')[1])}</b>${icon('open')}</a>${badge(row)}</div>
      <h3 dir="auto">${escape(row.title || (row.error ? row.key : t('loading')))}</h3>
      <div class="prw-status">${summary(row)}${followStatus(row)}</div>
      <div class="prw-evidence">${discussion(row)}</div>
      ${warning(row) ? `<p class="prw-danger">${t(row.delivery)}${retrying ? ' ' + t('retryPending') : ''}</p>` : ''}
      <div class="prw-foot"><div>${!row.paused && !row.done ? `<button class="${retry ? 'prw-follow' : 'prw-icon'} ${row.checking ? 'busy' : ''}" type="button" data-action="refresh" ${row.checking ? 'disabled' : ''} title="${t(retry ? 'retryPull' : 'refresh')}" aria-label="${t(retry ? 'retryPull' : 'refresh')}">${icon('refresh')}${retry ? t('retryPull') : ''}</button>` : ''}
      <span>${row.checking ? t('checking') : time(row.lastCheck)}</span></div>
      <div>${!open && canLink(row) && needsAction(row) ? button('configure', t('connect'), 'talk', 'prw-follow') : ''}
      <button type="button" data-action="details" aria-expanded="${open}">${row.done ? t(open ? 'less' : 'more') : t('settings')}${icon('down')}</button></div></div>
      ${open ? details(row) : ''}
    </article>`;
  }
  function toggleDetails(key) {
    const old = expanded;
    expanded = old === key ? '' : key;
    editing = deleting = '';
    if (adding || data.storageError) {
      adding = false;
      render();
      return;
    }
    message(data.storageError ? 'storage' : '');
    for (const article of panel.querySelectorAll('.prw-row')) {
      const id = article.dataset.key;
      if (id !== old && id !== key) continue;
      const row = data.rows.find((item) => item.key === id);
      const open = expanded === id;
      const control = article.querySelector('[data-action=details]');
      control.setAttribute('aria-expanded', String(open));
      if (row.done) control.firstChild.textContent = t(open ? 'less' : 'more');
      article.classList.toggle('is-open', open);
      const quick = article.querySelector('.prw-foot [data-action=configure]');
      if (quick) quick.hidden = open;
      else if (!open && canLink(row) && needsAction(row))
        control.insertAdjacentHTML('beforebegin', button('configure', t('connect'), 'talk', 'prw-follow'));
      article.querySelector('.prw-detail')?.remove();
      if (open) article.insertAdjacentHTML('beforeend', details(row));
    }
  }
  function results() {
    let items = data.rows.filter(filters[tab]);
    if (tab !== 'finished') {
      const empty = tab === 'all' && data.rows.some(filters.finished) ? 'allArchived' : 'emptyTab';
      return items.map(card).join('') || `<p class="prw-empty">${t(empty)}</p>`;
    }
    const query = archiveSearch.trim().toLowerCase();
    if (query) {
      items = items.filter((row) =>
        [row.key, row.title, row.tag, row.url, row.merged, row.closedBy, row.target]
          .some((value) => typeof value === 'string' && value.toLowerCase().includes(query)),
      );
    }
    const total = items.length;
    archiveStart = Math.max(0, Math.min(archiveStart, Math.floor((total - 1) / pageSize) * pageSize));
    const end = Math.min(total, archiveStart + pageSize);
    const page = items.slice(archiveStart, end);
    return `<p class="cw-archive-count" role="status">${t('resultCount')} · ${total ? `${archiveStart + 1}–${end} / ` : ''}${total}</p>
      ${page.map(card).join('') || `<p class="prw-empty">${t(query ? 'noMatch' : 'emptyTab')}</p>`}
      ${total > pageSize ? `<div class="cw-archive-pages">
        <button type="button" data-action="previous" ${archiveStart ? '' : 'disabled'}>${t('previous')}</button>
        <span>${archiveStart + 1}–${end} / ${total}</span>
        <button type="button" data-action="nextPage" ${end >= total ? 'disabled' : ''}>${t('nextPage')}</button>
      </div>` : ''}`;
  }
  function showArchive(start) {
    archiveStart = start;
    expanded = deleting = '';
    panel.querySelector('.cw-pr-results').innerHTML = results();
    applyStorageState();
  }
  function applyStorageState() {
    if (!data.storageError) return;
    for (const el of panel.querySelectorAll('button, form input')) {
      if (!['details', 'tab', 'previous', 'nextPage', 'cancel'].includes(el.dataset.action)) el.disabled = true;
    }
  }
  function render() {
    if (signal.aborted) return;
    const count = data.rows.filter(filters.all).length;
    if (!data.rows.length) tab = 'all';
    const active = panel.contains(panel.getRootNode().activeElement)
      ? panel.getRootNode().activeElement
      : null;
    const focusedKey = active?.closest('[data-key]')?.dataset.key;
    const pageAction = active?.dataset.action;
    panel.innerHTML = `<header><h2><span>${icon('branch')}</span>${t('title')}</h2>
      ${data.rows.length ? `<div class="cw-pr-capacity"><span>${t('capacity')} · ${count} / 20</span>
        <button type="button" data-action="add" class="${adding ? '' : 'prw-primary'}" ${!adding && full() ? 'disabled' : ''}>${icon(adding ? 'x' : 'plus')}${t(adding ? 'cancel' : 'add')}</button></div>` : ''}</header>
      ${full() && data.discovery?.error !== 'full' ? `<p class="prw-danger cw-pr-limit" role="status">${t(capacityProblem())}</p>` : ''}
      ${
        !ready
          ? `<p>${t('loading')}</p>`
          : `<div class="prw-discovery">
        <div><strong>${t('discovery')}</strong><p id="prw-sync-detail" role="status"></p></div>
        <button type="button" role="switch" aria-label="${t('discovery')}" aria-describedby="prw-sync-detail" aria-checked="${!!data.discovery?.enabled}" data-action="discovery"><span aria-hidden="true"></span></button>
      </div>${rulesList()}`
      }
      ${
        ready && (adding || !data.rows.length)
          ? `<form class="prw-add" data-form="add">
        ${!data.rows.length ? `<h3>${t('empty')}</h3><p>${t('emptyCopy')}</p>` : ''}
        <div><input name="url" type="text" maxlength="520" required autocomplete="off" value="${escape(addDraft)}" aria-label="${t('hint')}" placeholder="${t('hint')}"><button class="prw-primary" type="submit" ${full() ? 'disabled' : ''}>${t('submit')}</button></div><small>${t('help')}</small>
      </form>`
          : ''
      }
      <div class="prw-error" role="alert"></div>
      ${
        data.rows.length
          ? `<nav aria-label="${t('filters')}">${Object.entries(filters)
              .map(
                ([key, test]) =>
                  `<button type="button" data-action="tab" data-tab="${key}" aria-pressed="${key === tab}">${t(key === 'action' || key === 'merged' ? key + 'Tab' : key)}<span>${data.rows.filter(test).length}</span></button>`,
              )
              .join('')}</nav>
      ${tab === 'finished' ? `<div class="cw-archive-tools">
          <p>${t('archiveHint')}</p>
          <label>${t('archiveSearch')}<input name="archiveSearch" type="search" autocomplete="off" maxlength="200" placeholder="${t('searchHint')}" value="${escape(archiveSearch)}"></label>
        </div>` : ''}
      <div class="cw-pr-results">${results()}</div>`
          : ''
      }`;
    showDiscovery(data.discovery);
    const form = panel.querySelector('[data-form=link]');
    if (form) previewLink(form);
    applyStorageState();
    message(data.storageError ? 'storage' : error);
    if (!active || root.hidden) return;
    const row = [...panel.querySelectorAll('article')].find((e) => e.dataset.key === focusedKey);
    const match = pageAction
      ? [...panel.querySelectorAll('[data-action]')].find((e) =>
          e.dataset.action === pageAction && e.closest('[data-key]')?.dataset.key === focusedKey &&
          e.dataset.tab === active.dataset.tab && e.dataset.rule === active.dataset.rule &&
          e.dataset.index === active.dataset.index && !e.disabled)
      : [...panel.querySelectorAll('input')].find((e) => e.name === active.name &&
          e.closest('[data-key]')?.dataset.key === focusedKey && (e.type !== 'radio' || e.value === active.value));
    const target = match || row?.querySelector('[data-action=details]') ||
      panel.querySelector('[data-action=tab][aria-pressed=true]') || panel.querySelector('[name=url]');
    target?.focus({ preventScroll: true });
    if (match && active.selectionStart != null) match.setSelectionRange(active.selectionStart, active.selectionEnd);
  }
  function message(key) {
    error = key;
    const local = panel.querySelector('[data-form=link] .cw-pr-validation, [data-form=route]:focus-within .cw-pr-validation');
    const previous = panel.querySelector('.cw-pr-validation');
    if (previous && previous !== local) previous.textContent = '';
    const box = panel.querySelector('.prw-error');
    if (box) box.textContent = key && !local ? t(key) : '';
    if (local) local.textContent = key ? t(key) : '';
  }
  function clearConfirmation() {
    const checked = panel.querySelector('[name=agree]:checked, [name=future]:checked');
    if (!checked) return;
    checked.checked = false;
    checked.form.querySelector('[type=submit]').disabled = true;
  }
  function grantChanged(next, form, rulesChanged) {
    if (!form) return false;
    const { key, head, target, scope, thread, mode, long } = form.dataset;
    const row = next.rows.find((r) => r.key === (key || editing));
    if (!row || row.error || row.paused || row.done || !row.canLink || row.head !== head || row.target !== target)
      return true;
    if (form.dataset.form === 'link') return !canLink(row);
    return rulesChanged || !next.discovery?.login || !!next.discovery.error || row.scope?.id !== scope ||
      !row.linked || row.linked.inherited || row.linked.id !== thread || row.linked.mode !== mode ||
      ongoing(row.linked) !== (long === 'true');
  }
  async function load() {
    if (root.hidden || pending || polling || signal.aborted || document.hidden) return;
    const current = revision;
    polling = true;
    try {
      const next = await api.backend.invoke('list', {});
      if (current !== revision || signal.aborted) return;
      if (!Array.isArray(next?.rows)) throw new Error('unavailable');
      let invalidated = false;
      if (ready) {
        const rulesChanged =
          JSON.stringify(data.discovery?.rules) !== JSON.stringify(next.discovery?.rules) ||
          data.discovery?.error !== next.discovery?.error ||
          data.discovery?.login !== next.discovery?.login ||
          data.discovery?.enabled !== next.discovery?.enabled;
        const future = panel.querySelector('[name=future]:checked');
        const form = future?.form || panel.querySelector('[data-form=link]');
        invalidated = grantChanged(next, form, rulesChanged);
        showDiscovery(next.discovery);
        if (!invalidated && !next.storageError &&
            (editing || adding || deleting || panel.querySelector('input:focus') || future ||
              panel.querySelector('[name=url]')?.value)) {
          if (!rulesChanged) data.discovery = next.discovery;
          return;
        }
        if (!rulesChanged) data.discovery = next.discovery;
      }
      if (!ready || invalidated || JSON.stringify(next) !== JSON.stringify(data) || error === 'unavailable') {
        ready = true;
        data = next;
        if (invalidated || next.storageError) {
          drafts.delete(editing);
          editing = '';
        }
        error = invalidated ? 'access' : '';
        render();
      }
    } catch {
      clearConfirmation();
      message('unavailable');
      if (!ready) panel.querySelector('header + p')?.remove();
    } finally {
      polling = false;
    }
  }
  async function change(action, params) {
    if (pending || data.storageError) return;
    pending = true;
    revision++;
    panel.setAttribute('aria-busy', 'true');
    try {
      const result = await api.backend.invoke(action, params);
      if (signal.aborted) return;
      if (result.problem) {
        clearConfirmation();
        message(result.problem);
        return;
      }
      if (!Array.isArray(result.rows)) throw new Error('unavailable');
      if (
        action === 'discovery' &&
        (editing || adding || panel.querySelector('[name=url]')?.value) &&
        !data.discovery?.rules?.length
      ) {
        data.discovery = result.discovery;
        showDiscovery(data.discovery);
        message('');
        if (data.discovery?.checking) setTimeout(load, 500);
        return;
      }
      data = result;
      ready = true;
      error = '';
      editing = deleting = '';
      adding = false;
      if (action === 'add') {
        addDraft = '';
        tab = 'all';
        expanded = '';
      }
      if (['link', 'remove', 'unlink'].includes(action)) drafts.delete(params.key);
      if (action === 'remove') expanded = '';
      render();
      if (action === 'discovery' && data.discovery?.checking) setTimeout(load, 500);
    } catch {
      clearConfirmation();
      message('unavailable');
    } finally {
      pending = false;
      panel.removeAttribute('aria-busy');
    }
  }
  panel.addEventListener(
    'click',
    async (event) => {
      const el = event.target.closest('button[data-action]');
      if (!el || el.disabled || pending) return;
      const { action } = el.dataset;
      const key = el.closest('[data-key]')?.dataset.key;
      message(data.storageError ? 'storage' : '');
      revision++;
      if (action === 'previous' || action === 'nextPage') {
        showArchive(archiveStart + (action === 'previous' ? -pageSize : pageSize));
        panel.querySelector('article')?.focus();
        return;
      }
      if (action === 'discovery') {
        await change('discovery', { enabled: !data.discovery.enabled });
        return;
      }
      if (action === 'unroute') {
        await change('unroute', { id: el.dataset.rule });
        return;
      }
      if (action === 'select') {
        const input = panel.querySelector('[name=thread]');
        const s = sessions[Number(el.dataset.index)];
        input.value = s.id;
        previewLink(input.form);
        input.focus();
        return;
      }
      if (action === 'add') {
        adding = !adding;
        if (!adding) addDraft = '';
        editing = deleting = '';
      } else if (action === 'tab') {
        tab = el.dataset.tab;
        expanded = editing = deleting = '';
        adding = false;
      } else if (action === 'details') {
        toggleDetails(key);
        return;
      } else if (action === 'cancel') {
        drafts.delete(editing);
        editing = deleting = '';
        adding = false;
      } else if (action === 'delete') {
        deleting = key;
      } else if (action === 'configure') {
        if (data.storageError) return;
        expanded = key;
        adding = false;
        editing = key;
        deleting = '';
        sessions = [];
        const rev = revision;
        render();
        panel.querySelector('[name=thread]')?.focus();
        try {
          const opts = await api.backend.invoke('sessions', {});
          if (rev !== revision || editing !== key || signal.aborted) return;
          sessions = Array.isArray(opts) ? opts : [];
          const holder = panel.querySelector('[data-form=link]');
          if (holder && sessions.length) {
            holder.querySelector('.prw-sessions').innerHTML = recentOptions();
            previewLink(holder, false);
          }
        } catch {
          /* A local link is also accepted when recent activity is unavailable. */
        }
        return;
      } else {
        await change(action, { key });
        return;
      }
      render();
      if (adding) panel.querySelector('[name=url]')?.focus();
      if (deleting) panel.querySelector('[data-action=cancel]')?.focus();
    },
    { signal },
  );
  panel.addEventListener(
    'input',
    (e) => {
      if (e.target.name === 'archiveSearch') {
        archiveSearch = e.target.value;
        showArchive(0);
      }
      if (e.target.name === 'url') addDraft = e.target.value;
      if (e.target.name === 'thread') previewLink(e.target.form);
    },
    { signal },
  );
  panel.addEventListener(
    'change',
    (e) => {
      if (e.target.name === 'future') {
        e.target.form.querySelector('button[type=submit]').disabled = !e.target.checked;
        return;
      }
      if (['mode', 'persistent', 'agree'].includes(e.target.name))
        previewLink(e.target.form, e.target.name !== 'agree');
    },
    { signal },
  );
  panel.addEventListener(
    'submit',
    (event) => {
      event.preventDefault();
      const form = event.target;
      const values = Object.fromEntries(new FormData(form));
      if (form.dataset.form === 'add') {
        if (full()) return message(capacityProblem());
        void change('add', { url: values.url });
      } else if (form.dataset.form === 'route') {
        if (values.future !== 'on') return;
        const { key, head, target, thread, mode, scope } = form.dataset;
        void change('route', {
          key, head, target, thread, mode, scope,
          persistent: form.dataset.long === 'true',
          confirm: true,
        });
      } else if (form.dataset.form === 'link' && editing && values.agree === 'on' && values.thread?.trim()) {
        const draft = drafts.get(editing);
        if (draft?.thread !== values.thread || draft.mode !== values.mode ||
            (values.mode === 'diagnose' && draft.persistent !== (values.persistent === 'true'))) {
          previewLink(form);
          return;
        }
        void change('link', {
          key: editing,
          head: form.dataset.head,
          target: form.dataset.target,
          thread: values.thread.trim(),
          mode: values.mode,
          ...(values.mode === 'diagnose' && values.persistent === 'true' ? { persistent: true } : {}),
          confirm: true,
        });
      }
    },
    { signal },
  );
  panel.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing || pending || event.target.name === 'archiveSearch') return;
      if (event.key === 'Escape' && (adding || editing || deleting || expanded)) {
        event.preventDefault();
        if (adding) addDraft = '';
        drafts.delete(editing);
        if (!adding && !editing && !deleting) expanded = '';
        adding = false;
        editing = deleting = error = '';
        revision++;
        render();
      }
    },
    { signal },
  );
  root.append(panel);
  panel.dataset.theme = api.colorScheme;
  const offTheme = api.onColorSchemeChange((s) => {
    panel.dataset.theme = s;
  });
  const offLocale = api.onLocaleChange((l) => {
    strings = l.startsWith('zh') ? zh : en;
    render();
  });
  render();
  void load();
  const timer = setInterval(load, 2400);
  document.addEventListener('visibilitychange', load, { signal });
  function dispose() {
    if (signal.aborted) return;
    abort.abort();
    clearInterval(timer);
    offTheme();
    offLocale();
    panel.remove();
  }
  api.signal.addEventListener('abort', dispose, { once: true });
  return dispose;
}
