import { zh, en } from './strings.mjs';
export function mountIssues(root, api, esc) {
  let cn = api.locale.startsWith('zh'),
    dead = false,
    busy = false,
    generation = 0,
    progress = null,
    data,
    position = { start: 0, id: '', offset: 0 },
    problem = '',
    refreshError = '',
    editing = null,
    draft = '';
  const t = (a, b) => (cn ? a : b);
  const time = (v) => new Date(v).toLocaleString(cn ? 'zh-CN' : 'en-GB', { hour12: false });
  const button = (action, label, attr = '') =>
    '<button type="button" data-i="' + action + '" ' + attr + '>' + label + '</button>';
  const anchor = (url, title) =>
    '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + ' ↗</a>';
  function pager(name, at, total) {
    return total <= 12
      ? ''
      : '<div class="iw-line">' +
          button(name, t('上一页', 'Previous'), 'data-at="' + (at - 12) + '" ' + (at ? '' : 'disabled')) +
          ' ' +
          (at + 1) +
          '–' +
          Math.min(at + 12, total) +
          ' / ' +
          total +
          button(
            name,
            t('下一页', 'Next'),
            'data-at="' + (at + 12) + '" ' + (at + 12 >= total ? 'disabled' : ''),
          ) +
          '</div>';
  }
  function link(r, e) {
    const id = e?.id || '',
      thread = (e || r).thread;
    const label = e ? t('回复会话', 'Reply chat') : t('提交会话', 'Submission chat');
    const edit = editing?.id === r.id && editing.event === id;
    return (
      '<div class="iw-map"><span>' +
      label +
      ' · ' +
      (thread
        ? '<code dir="ltr">thread://' + esc(thread) + '?hostId=local</code>'
        : t('归属待核', 'Unassigned')) +
      '</span>' +
      button(
        'edit',
        edit ? t('取消', 'Cancel') : thread ? t('修改', 'Edit') : t('手工关联', 'Link manually'),
        'data-event="' + esc(id) + '"',
      ) +
      (edit
        ? '<form data-event="' +
          esc(id) +
          '"><p class="cw-bind-note">' +
          t('仅记录这次操作的本机会话。关联或解除都不会更改提醒收件人。',
            'This records the local chat for this action. Linking or unlinking does not change alert delivery.') +
          '</p><input type="text" name="local" required maxlength="120" autocomplete="off" aria-label="' +
          label +
          '" placeholder="thread://…?hostId=local" value="' +
          esc(draft) +
          '"><button class="prw-primary">' +
          t('保存', 'Save') +
          '</button>' +
          (thread ? button('clear', t('解除关联', 'Unlink'), 'data-event="' + esc(id) + '"') : '') +
          '</form>'
        : '') +
      '</div>'
    );
  }
  function association(role) {
    switch (role) {
      case 'OWNER':
        return t('仓库所有者', 'Repository owner');
      case 'MEMBER':
        return t('组织成员', 'Organization member');
      case 'COLLABORATOR':
        return t('仓库协作者', 'Repository collaborator');
      case 'CONTRIBUTOR':
        return t('项目贡献者', 'Contributor');
      case 'FIRST_TIME_CONTRIBUTOR':
        return t('首次贡献者', 'First-time contributor');
      case 'FIRST_TIMER':
        return t('首次参与开源贡献', 'First-time open source contributor');
      case 'MANNEQUIN':
        return t('迁移的历史账号', 'Migrated account');
      case 'NONE':
        return t('无仓库关联', 'No repository affiliation');
      default:
        return t('身份未注明', 'Affiliation unknown');
    }
  }
  function entry(r, e) {
    const label =
      e.kind === 'ClosedEvent'
        ? t('关闭', 'Closed')
        : e.kind === 'ReopenedEvent'
          ? t('重开', 'Reopened')
          : e.mine
            ? t('本人', 'You')
            : e.bot
              ? t('机器人', 'Bot')
              : association(e.role);
    return (
      '<li tabindex="-1"><strong>@' +
      esc(e.author) +
      '</strong> · ' +
      label +
      ' · ' +
      time(e.at) +
      (e.edited ? ' · ' + t('编辑于 ', 'Edited ') + time(e.updated) : '') +
      (e.missing ? ' · ' + t('本次未见，保留旧记录', 'Absent from latest read') : '') +
      (e.url
        ? ' · ' +
          anchor(e.url, t('原评论', 'Original comment')) +
          '<p dir="auto">' +
          esc(e.excerpt) +
          (e.truncated ? '…' : '') +
          '</p>'
        : '') +
      (e.mine ? link(r, e) : '') +
      '</li>'
    );
  }
  const labels = () => ({
    all: t('全部', 'All'),
    attention: t('反馈待核', 'Feedback'),
    tracking: t('已有 PR', 'Linked PR'),
    verify: t('结果待核', 'Outcome'),
    waiting: t('等回复', 'Waiting'),
    reviewed: t('已核', 'Reviewed'),
  });
  function evidence(r) {
    const f = r.feedback;
    if (!f) return '';
    const links = [],
      seen = new Set();
    for (const [e, label] of [
      [f.team, t('仓库方', 'Repository team')],
      [f.latest, t('最近反馈', 'Latest feedback')],
      [f.first, t('最早反馈', 'First feedback')],
      [f.mine, t('本人留言', 'Your comment')],
    ]) {
      if (!e || seen.has(e.url)) continue;
      seen.add(e.url);
      links.push(anchor(e.url, label + ' @' + e.author));
    }
    const state = { OPEN: t('开放', 'open'), MERGED: t('已合并', 'merged'), CLOSED: t('已关闭', 'closed') };
    for (const p of r.pulls || []) {
      const title =
        (p.mine ? t('本人 PR', 'Your PR') : t('他人 PR', 'Other PR')) +
        ' ' +
        (p.repo === r.repo ? '' : p.repo + ' ') +
        '#' +
        p.number +
        ' · ' +
        state[p.state];
      links.push(anchor('https://github.com/' + p.repo + '/pull/' + p.number, title));
    }
    const note =
      r.state === 'CLOSED'
        ? r.stateReason === 'NOT_PLANNED'
          ? t('不计划处理', 'Not planned')
          : r.stateReason === 'DUPLICATE'
            ? t('重复工单', 'Duplicate')
            : t('已关闭，结果需另核', 'Closed, check the outcome')
        : f.onlyBots
          ? t('仅机器人回复', 'Bot replies only')
          : f.missing
            ? t('部分旧记录本次未见', 'Some prior entries are missing')
            : !f.latest && !r.pulls?.length
              ? t('尚无他人回复', 'No replies from others yet')
              : '';
    return (
      (note ? '<small>' + note + '</small>' : '') +
      (links.length ? '<div class="prw-evidence">' + links.join('') + '</div>' : '')
    );
  }
  function controls(errors) {
    if (!data?.auto) return '';
    const { auto } = data;
    const checked = auto.enabled;
    const autoText = !data.login
      ? t('先手动刷新，核对 GitHub 账号。', 'Refresh first to confirm your GitHub account.')
      : !checked
        ? t('当前仅手动刷新。开启自动检查后，可另行授权会话提醒。',
            'Manual refresh only. Enable automatic checks to set up optional chat alerts.')
        : auto.running
          ? t('检查中，保留上次完整记录。', 'Checking. Showing the last complete read.')
          : auto.next
            ? t('下次检查 ', 'Next check ') + time(auto.next)
            : t('已暂停，排除原因后手动刷新。', 'Paused. Resolve the problem and refresh manually.');
    const adding = editing?.type === 'include';
    return (
      '<div class="prw-discovery iw-auto"><div><strong>' +
      t('每小时检查公开工单', 'Check public issues hourly') +
      '</strong><p>' +
      autoText +
      '</p>' +
      (auto.problem
        ? '<p class="prw-danger">' +
          esc(errors[auto.problem] || (cn ? zh : en)[auto.problem] || errors.incomplete) +
          '</p>'
        : '') +
      '</div>' +
      button(
        'auto',
        '<span></span>',
        'role="switch" aria-label="' +
          t('每小时检查公开工单', 'Check public issues hourly') +
          '" aria-checked="' +
          checked +
          '" ' +
          (!checked && (!data.login || auto.problem === 'storage') ? 'disabled' : ''),
      ) +
      '</div>' +
      inboxPanel(errors) +
      '<div class="iw-line iw-tools">' +
      button('include', adding ? t('取消', 'Cancel') : t('按链接补录工单', 'Include by URL')) +
      (checked ? button('reloadLocal', t('重读本地记录', 'Reload local data')) : '') +
      '</div>' +
      (adding
        ? form(
            'include',
            t('本人公开工单链接', 'Your public issue URL'),
            t('补录并刷新', 'Include and refresh'),
            t(
              '可补录已关闭的本人公开 Issue。仅查询指定工单与原跟进范围。',
              'Include your closed public issue alongside the usual refresh.',
            ),
          )
        : '')
    );
  }
  function inboxScope(long) {
    return long
      ? t('只提醒仓库方成员的新留言，不含机器人。', 'Only new comments from the repository team. Bots are excluded.')
      : t('沿用原有范围，包括仓库方和参与者留言、工单关闭或重开。',
          'Includes team and participant comments and issue closures or reopenings, as before.');
  }
  function inboxConsent(long) {
    return long
      ? t('我同意长期向此会话发送只读提醒，受每日限额约束。', 'Allow ongoing read-only alerts to this chat under the shared daily setting.')
      : t('我同意向此会话发送只读提醒，最多 3 次。', 'Allow up to 3 read-only alerts to this chat.');
  }
  function inboxPanel(errors) {
    const { auto, inbox } = data;
    if (!inbox || (!auto.enabled && !inbox.enabled && !inbox.delivery)) return '';
    const s = cn ? zh : en;
    const { enabled, delivery, left, thread, pendingAt, pendingCount, blockedCount } = inbox;
    const long = inbox.persistent === true;
    const blocked = inbox.blocked || blockedCount > 0;
    const edit = editing?.type === 'inbox';
    const failed = ['noHost', 'mailboxFull', 'storage', 'uncertain', 'access'].includes(delivery);
    const dated = ['mailbox', 'started', 'uncertain', 'sending'].includes(delivery);
    const retrying = enabled && !blocked && pendingCount > 0 && ['noHost', 'mailboxFull'].includes(delivery);
    const exhausted = !enabled && !long && left === 0 && ['mailbox', 'started'].includes(delivery);
    const unavailable = !data.login || auto.problem || auto.running || delivery === 'storage' || delivery === 'sending';
    const change = enabled ? button('stop', t('停止提醒', 'Stop alerts')) : auto.enabled
      ? button('inbox', edit ? s.cancel : t('指定收件会话', 'Choose a chat'), !edit && unavailable ? 'disabled' : '')
      : '';
    const limit = long ? s.longTerm : Number.isInteger(left) ? `${s.remaining} ${left} / 3` : s.limited;
    const receipt = delivery === 'storage'
      ? t('无法读写提醒记录，请先核对本地存储。', 'Cannot read or save alerts. Check local storage first.')
      : s[delivery] || errors.incomplete;
    const canRetry = enabled && blocked && auto.enabled && !['uncertain', 'sending', 'storage'].includes(delivery);
    return `<div class="iw-inbox cw-inbox-section" tabindex="-1">
      <div class="iw-line"><strong>${t('会话提醒', 'Chat alerts')} · ${enabled ? limit : t('未开启', 'Off')}</strong>${change}</div>
      ${thread ? `<p>${enabled ? s.recipient : t('上次收件会话', 'Previous destination')} · <code dir="ltr">thread://${esc(thread)}?hostId=local</code></p>` : ''}
      ${enabled ? `<p>${inboxScope(long)} ${t('仅自动检查会触发提醒。停止提醒或关闭自动检查会清除授权和待办，已入信箱的消息无法撤回。',
        'Only automatic checks trigger alerts. Stopping alerts or automatic checks clears this grant and pending items. Queued messages cannot be recalled.')}</p>
        ${!long ? `<p>${t('现有授权仍限 3 次。要改为长期，请先停止提醒，再重新指定会话并确认。',
          'The current grant remains capped at 3. Stop alerts first, then choose a chat and confirm a new ongoing grant.')}</p>` : ''}`
        : !edit ? `<p>${t('记录提交或回复会话不会开启提醒。', 'Linking a submission or reply does not enable alerts.')}</p>` : ''}
      ${pendingCount > 0 || pendingAt != null ? `<p class="iw-new">${t('待办事项', 'Pending items')}${pendingCount > 0 ? ' · ' + esc(pendingCount) : ''}${pendingAt != null ? ' · ' + s.pendingSince + ' ' + time(pendingAt) : ''}</p>
        ${!blocked || pendingCount > blockedCount ? `<p>${long ? s.pendingHint : s.dailyWait}</p>` : ''}` : ''}
      ${delivery ? `<p class="${failed ? 'prw-danger' : ''}">${s.notice} · ${esc(receipt)}${dated && inbox.at != null ? ' · ' + time(inbox.at) : ''}${retrying ? ' ' + s.retryPending : ''}</p>` : ''}
      ${exhausted ? `<p class="iw-new">${s.exhausted} ${s.recheck}</p>` : ''}
      ${blocked ? `<p class="prw-danger">${s.blocked}${blockedCount > 0 ? ' · ' + esc(blockedCount) : ''} · ${s.retryHint}</p>` : ''}
      ${canRetry ? `<div class="iw-line cw-inbox-retry"><p>${t('排除故障后，恢复的待办将由自动检查重新核对，可能消耗模型额度。',
        'After fixing the problem, resume for rechecking on an automatic check. This may use model credits.')}</p>
        ${button('retry', t('确认恢复受阻提醒', 'Confirm resuming blocked alerts'), unavailable ? 'disabled' : '')}</div>` : ''}
      ${edit && !enabled ? inboxForm() : ''}
    </div>`;
  }
  function inboxForm() {
    const s = cn ? zh : en;
    const long = editing.persistent;
    const name = t('本机收件会话', 'Local destination');
    return `<form class="iw-setup" data-type="inbox">
      <label class="cw-inbox-field">${name}<input type="text" name="thread" required maxlength="150" autocomplete="off" placeholder="thread://…?hostId=local" value="${esc(draft)}"></label>
      <fieldset class="cw-grant-duration"><legend>${s.duration}</legend>
        <label><input type="radio" name="persistent" value="true" ${long ? 'checked' : ''}>${s.longTerm}</label>
        <label><input type="radio" name="persistent" value="false" ${long ? '' : 'checked'}>${s.limited}</label>
      </fieldset>
      <div class="cw-grant-preview">
        <p>${s.recipient} · <bdi class="cw-inbox-target">${esc(draft.trim() || s.chooseRecipient)}</bdi></p>
        <p>@${esc(data.login)} · ${t('本人公开 Issue 和收录的本人公开 PR。跳过已有专属会话、已暂停、检查出错、投递中、受阻或回执不明的 PR。',
          'Your public issues and recorded public PRs. Skips PRs with a dedicated chat, paused tracking, check errors, or a pending, blocked or unconfirmed delivery.')}</p>
        <p class="cw-grant-scope">${inboxScope(long)}</p>
        <p>${t('仅自动检查时合并提醒新反馈，不补发历史。手动刷新不发送，不授权返修或公开回复。',
          'Automatic checks batch new feedback only. No history replay or alerts on manual refresh. No fixes or public replies.')}</p>
        <p>${s.fees}</p>
      </div>
      <label><input type="checkbox" name="consent" required ${editing.consent ? 'checked' : ''}><span class="cw-inbox-consent">${inboxConsent(long)}</span></label>
      <button type="submit" class="prw-primary" ${!draft.trim() || !editing.consent ? 'disabled' : ''}>${t('开启会话提醒', 'Enable chat alerts')}</button>
    </form>`;
  }
  function form(type, name, submit, help) {
    return `<form class="iw-setup" data-type="${type}"><p>${help}</p>
      <input type="text" required maxlength="280" autocomplete="off" aria-label="${name}" placeholder="https://github.com/owner/repo/issues/123" value="${esc(draft)}">
      <button type="submit" class="prw-primary" ${!draft.trim() ? 'disabled' : ''}>${submit}</button>
    </form>`;
  }
  function filters() {
    if (!data?.counts?.all) return '';
    return (
      '<nav aria-label="' +
      t('筛选工单', 'Filter issues') +
      '">' +
      Object.entries(labels())
        .map(([k, label]) =>
          button(
            'filter',
            label + '<span>' + data.counts[k] + '</span>',
            'aria-pressed="' + (data.filter === k) + '" data-filter="' + k + '"',
          ),
        )
        .join('') +
      '</nav>'
    );
  }
  function card(r) {
    const expanded = r.id === position.id;
    return (
      '<article tabindex="-1" class="prw-row" data-issue="' +
      esc(r.id) +
      '"><div class="iw-line">' +
      anchor(r.url, r.repo + ' #' + r.number) +
      '<span>' +
      (r.state === 'OPEN' ? t('开放', 'Open') : t('关闭', 'Closed')) +
      ' · <b class="' +
      (r.reviewed ? 'iw-ok' : 'iw-new') +
      '">' +
      (r.reviewed ? t('已核', 'Reviewed') : t('待核', 'Needs review')) +
      '</b></span></div><h3 dir="auto">' +
      esc(r.title) +
      '</h3>' +
      evidence(r) +
      '<div class="iw-line"><small>' +
      time(r.updated) +
      ' · ' +
      (r.thread ? t('已关联', 'Linked') : t('归属待核', 'Unassigned')) +
      '</small>' +
      button(
        'expand',
        expanded ? t('收起', 'Collapse') : t('核对记录', 'History') + ' (' + r.count + ')',
        'aria-expanded="' + expanded + '"',
      ) +
      '</div>' +
      (expanded
        ? link(r) +
          '<ol start="' +
          (position.offset + 1) +
          '">' +
          (r.events || []).map((e) => entry(r, e)).join('') +
          '</ol>' +
          pager('events', position.offset, r.count) +
          button(
            'mark',
            r.reviewed ? t('改回待核', 'Reopen review') : t('标为已核', 'Mark reviewed'),
            'class="prw-primary"',
          )
        : '') +
      '</article>'
    );
  }
  function focusOn(target, first = false) {
    if (!target || dead || root.hidden || !root.isConnected || root.ownerDocument.hidden) return;
    target.focus({ preventScroll: true });
    if (root.getRootNode().activeElement === target)
      target.scrollIntoView?.({ block: first ? 'start' : 'nearest', inline: 'nearest', behavior: 'instant' });
  }
  function restore({ action, id, event }) {
    const row = Array.from(root.querySelectorAll('article')).find((el) => el.dataset.issue === id);
    if (problem)
      return focusOn(editing ? root.querySelector('input') : root.querySelector('[data-i=reload]'));
    if (action === 'filter') return focusOn(root.querySelector('[data-i=filter][aria-pressed=true]'));
    if (action === 'reloadLocal' && editing?.type === 'inbox') return focusOn(root.querySelector('[name=thread]'));
    if (action === 'retry') return focusOn(root.querySelector('.cw-inbox-section'));
    if (action === 'auto' || action === 'stop' || action === 'inbox' || action === 'include') {
      const next =
        action === 'stop' || action === 'inbox' ? (data.inbox?.enabled ? 'stop' : 'inbox') : action;
      return focusOn(root.querySelector('[data-i=' + next + ']') || root.querySelector('[data-i=refresh]'));
    }
    if (action === 'rows' || action === 'events')
      return focusOn(root.querySelector(action === 'rows' ? 'article' : 'ol li'), true);
    if (action === 'edit')
      return focusOn(
        Array.from(row?.querySelectorAll('[data-i=edit]') || []).find((el) => el.dataset.event === event),
      );
    if (action === 'expand' || action === 'mark')
      return focusOn(
        row?.querySelector('[data-i=' + action + ']') ||
          root.querySelector('[data-i=filter][aria-pressed=true]') ||
          root.querySelector('[data-i=refresh]'),
      );
    focusOn(root.querySelector('[data-i=refresh]'));
  }
  function status() {
    root.setAttribute('aria-busy', String(busy));
    for (const input of root.querySelectorAll('input')) {
      if (input.type === 'checkbox' || input.type === 'radio') input.disabled = busy;
      else input.readOnly = busy;
    }
    const box = root.querySelector('[role=status]');
    if (box)
      box.textContent = !busy
        ? ''
        : progress
          ? t('刷新中 ', 'Reading ') +
            progress.done +
            ' / ' +
            (progress.total ?? '…') +
            ' · ' +
            progress.pages
          : t('读取中…', 'Reading…');
  }
  function errorLabels() {
    return {
      invalid: t('请核对会话与操作授权。', 'Check the chat and permissions.'),
      invalidUrl: t('请粘贴完整的 GitHub Issue 链接。', 'Paste a full GitHub issue URL.'),
      notOwned: t('仅支持当前账号本人公开的 Issue。', 'Only your own public issues can be included.'),
      manyLinks: t('关联 PR 超过 20 条，保留上次记录。', 'Over 20 linked PRs. Snapshot unchanged.'),
      budget: t('超过自动检查范围，请手动刷新。', 'Automatic check limit reached. Refresh manually.'),
      checking: t('自动检查正在运行，请稍后重试。', 'Automatic check in progress. Try again shortly.'),
      accountChanged: t('请切回原 GitHub 账号。', 'Switch back to the original account.'),
      limit: t('已限流，请稍后手动刷新。', 'Rate limited. Refresh manually later.'),
      large: t('检索超过 1000 条，未替换记录。', 'Over 1,000 results. Snapshot unchanged.'),
      storage: t('本地记录读写失败。', 'Local storage unavailable.'),
      stale: t('记录已变化或正在刷新，请重新载入。', 'Busy or changed. Reload records.'),
      incomplete: t('结果不完整或读取中发生变化。', 'Incomplete or changed during refresh.'),
    };
  }
  function render() {
    if (dead) return;
    const errors = errorLabels();
    root.innerHTML =
      '<header><h2>' +
      t('Issue 跟进', 'Issue Watch') +
      '</h2>' +
      button('refresh', t('手动刷新', 'Refresh'), 'class="prw-primary" ' + (data ? '' : 'disabled')) +
      '</header><p>' +
      t(
        '查看本人公开工单、仓库方回复和关联 PR。由你判断是否需要行动。',
        'Review your public issues, repository replies and linked PRs. You decide what needs action.',
      ) +
      '</p><div class="iw-line"><small>' +
      (data?.checked
        ? '@' +
          esc(data.login) +
          ' · ' +
          t('上次成功 ', 'Last success ') +
          time(data.checked) +
          ' · ' +
          (data.counts?.all ?? data.total)
        : t('尚未刷新', 'Not refreshed')) +
      '</small><span role="status"></span></div>' +
      '<div class="cw-issue-settings">' + controls(errors) + '</div>' +
      '<div class="iw-newer" hidden>' +
      button('reloadLocal', t('有更新，重读本地记录', 'Updates available. Reload local data')) +
      '</div><div role="alert">' +
      (refreshError
        ? '<p>' + esc(errors[refreshError] || (cn ? zh : en)[refreshError] || errors.incomplete) + '</p>'
        : '') +
      (problem
        ? (problem === refreshError
            ? ''
            : esc(errors[problem] || (cn ? zh : en)[problem] || errors.incomplete)) +
          (editing ? '' : button('reload', t('重读本地记录', 'Reload local data')))
        : '') +
      '</div>' +
      filters() +
      (data?.checked && !data.total
        ? '<p>' + t('未找到符合条件的 Issue。', 'No matching issues.') + '</p>'
        : '') +
      (data?.rows?.map(card).join('') || '') +
      pager('rows', position.start, data?.total || 0);
    if (problem && editing) {
      const field = root.querySelector('input[type="text"]');
      const alert = root.querySelector('[role=alert]');
      if (field && alert) {
        field.setAttribute('aria-invalid', 'true');
        alert.classList.add('iw-validation');
        field.after(alert);
      }
    }
    status();
  }
  async function run(method, next = position, params = {}, intent = null) {
    if (busy || dead) return;
    busy = true;
    problem = '';
    const epoch = generation,
      origin = root.getRootNode().activeElement;
    progress = null;
    status();
    if (method === 'issuesRefresh') root.querySelector('[role=alert]')?.replaceChildren();
    try {
      let token;
      do {
        const result = await api.backend.invoke(method, {
          ...next,
          ...params,
          revision: data?.revision ?? 0,
          ...(token ? { token } : {}),
        });
        if (dead) return;
        if (result.problem) {
          problem = result.problem;
          break;
        }
        token = result.token;
        if (token) {
          progress = result;
          status();
          continue;
        }
        // An urgent stop must not erase a different form or overwrite a newer binding.
        if (params.enabled === false && editing && editing.type !== 'inbox') {
          data = { ...data, auto: result.auto, inbox: result.inbox };
          break;
        }
        if (!Array.isArray(result.rows)) throw Error('unavailable');
        const keepRecipient = intent?.action === 'reloadLocal' && editing?.type === 'inbox' &&
          data.login === result.login && result.auto?.enabled && !result.auto.problem &&
          result.inbox && !result.inbox.enabled && result.inbox.delivery !== 'storage';
        data = result;
        position = { ...next, start: result.start ?? next.start, filter: result.filter ?? 'all' };
        if (result.included) {
          position.id = result.included;
          if (intent) intent = { action: 'expand', id: result.included };
        }
        if (position.id && !result.rows.some((r) => r.id === position.id))
          position = { ...position, id: '', offset: 0 };
        if (keepRecipient) {
          editing.consent = false;
          break;
        }
        editing = null;
        draft = '';
      } while (token);
    } catch {
      problem = method === 'issuesRefresh' ? 'github' : 'unavailable';
    } finally {
      if (problem && editing?.type === 'inbox') editing.consent = false;
      if (method === 'issuesRefresh' && !['invalidUrl', 'notOwned'].includes(problem)) refreshError = problem;
      busy = false;
      progress = null;
      const active = root.getRootNode().activeElement;
      const keep = intent && generation === epoch && active === origin;
      render();
      if (keep) restore(intent);
    }
  }
  root.onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || b.disabled || busy) return;
    const id = b.closest('article')?.dataset.issue,
      event = b.dataset.event || '',
      action = b.dataset.i,
      at = Number(b.dataset.at);
    const intent = { action, id, event };
    const same = editing && editing.id === id && editing.event === event;
    if (
      editing &&
      (draft !== editing.original || editing.consent) &&
      !(same && ['edit', 'clear'].includes(action)) &&
      editing.type !== action &&
      !(editing.type === 'inbox' && action === 'reloadLocal') &&
      !['stop'].includes(action) &&
      !(action === 'auto' && data.auto.enabled)
    ) {
      root.querySelector('[role=status]').textContent = t(
        '请先保存或取消当前编辑。',
        'Save or cancel the current edit first.',
      );
      focusOn(root.querySelector('input'));
      return;
    }
    if (action === 'auto')
      return run(
        'issuesAuto',
        position,
        { enabled: !data.auto.enabled, confirm: true, login: data.login, autoRevision: data.auto.revision },
        intent,
      );
    if (action === 'stop')
      return run('inbox', position, { enabled: false, pushRevision: data.inbox.revision }, intent);
    if (action === 'retry') {
      const { inbox, auto } = data;
      if (!inbox?.enabled || !auto?.enabled || auto.problem || auto.running ||
          !(inbox.blocked || inbox.blockedCount > 0) || ['uncertain', 'sending', 'storage'].includes(inbox.delivery)) return;
      return run('inboxRetry', position, { pushRevision: inbox.revision, confirm: true }, intent);
    }
    if (action === 'filter')
      return run('issuesList', { start: 0, offset: 0, id: '', filter: b.dataset.filter }, {}, intent);
    if (action === 'inbox' || action === 'include') {
      editing = editing?.type === action ? null : { type: action, original: '', consent: false, persistent: true };
      draft = '';
      problem = '';
      render();
      if (editing) focusOn(root.querySelector('.iw-setup input'));
      else restore(intent);
      return;
    }
    if (action === 'refresh' || action === 'reload' || action === 'reloadLocal')
      return run(
        action === 'refresh' ? 'issuesRefresh' : 'issuesList',
        action === 'refresh' ? { start: 0, id: '', offset: 0 } : position,
        {},
        intent,
      );
    if (action === 'rows')
      return run('issuesList', { start: at, id: '', offset: 0, filter: position.filter }, {}, intent);
    if (action === 'events') return run('issuesList', { ...position, offset: at }, {}, intent);
    if (action === 'expand')
      return run('issuesList', { ...position, id: position.id === id ? '' : id, offset: 0 }, {}, intent);
    const r = data.rows.find((r) => r.id === id);
    if (action === 'mark') return run('issuesMark', position, { reviewed: !r.reviewed }, intent);
    if (action === 'clear')
      return run('issuesBind', position, { event, thread: '' }, { ...intent, action: 'edit' });
    if (action === 'edit') {
      draft = (event ? r.events.find((e) => e.id === event) : r).thread || '';
      editing = same ? null : { id, event, original: draft };
      problem = '';
      render();
      if (editing) focusOn(root.querySelector('input'));
      else restore(intent);
    }
  };
  root.onkeydown = (e) => {
    if (e.key !== 'Escape' || e.isComposing || !editing || busy) return;
    e.preventDefault();
    const intent = { action: editing.type || 'edit', id: editing.id, event: editing.event };
    editing = null;
    draft = problem = '';
    render();
    restore(intent);
  };
  root.oninput = (e) => {
    if (!editing || busy) return;
    const form = e.target.form;
    if (e.target.name === 'consent') editing.consent = e.target.checked;
    else {
      if (e.target.name === 'persistent') editing.persistent = e.target.value === 'true';
      else draft = e.target.value;
      if (editing.type === 'inbox') {
        editing.consent = false;
        form.elements.consent.checked = false;
        form.querySelector('.cw-inbox-target').textContent = draft.trim() || (cn ? zh : en).chooseRecipient;
        form.querySelector('.cw-grant-scope').textContent = inboxScope(editing.persistent);
        form.querySelector('.cw-inbox-consent').textContent = inboxConsent(editing.persistent);
      }
      if (problem && !refreshError) {
        e.target.removeAttribute('aria-invalid');
        root.querySelector('.iw-validation')?.replaceChildren();
        problem = '';
      }
    }
    if (form?.dataset.type)
      form.querySelector('[type=submit]').disabled =
        !draft.trim() || (editing.type === 'inbox' && !editing.consent);
    root.querySelector('[role=status]').textContent = '';
  };
  root.onsubmit = (e) => {
    e.preventDefault();
    if (!draft.trim() || !editing) return;
    if (editing.type === 'inbox' && e.target.dataset.type === 'inbox') {
      const { consent, persistent, thread } = e.target.elements;
      if (!editing.consent || !consent.checked || thread.value.trim() !== draft.trim() ||
          (persistent.value === 'true') !== editing.persistent || !data.auto.enabled || data.auto.problem ||
          data.inbox.enabled || ['storage', 'sending'].includes(data.inbox.delivery)) return;
      return run(
        'inbox',
        position,
        {
          enabled: true,
          thread: draft.trim(),
          ...(editing.persistent ? { persistent: true } : {}),
          confirm: true,
          login: data.login,
          autoRevision: data.auto.revision,
          pushRevision: data.inbox.revision,
        },
        { action: 'inbox' },
      );
    }
    if (editing.type === 'include' && e.target.dataset.type === 'include')
      return run(
        'issuesRefresh',
        { start: 0, id: '', offset: 0 },
        { include: draft.trim() },
        { action: 'include' },
      );
    if (editing.type || editing.id !== position.id || editing.event !== e.target.dataset.event) return;
    run(
      'issuesBind',
      position,
      { event: e.target.dataset.event, thread: draft.trim() },
      { action: 'edit', ...editing },
    );
  };
  const off = api.onLocaleChange((l) => {
    cn = l.startsWith('zh');
    render();
  });
  // Only read local status while this view is open. Never replace a draft or move focus on its own.
  let polling = false;
  async function checkLocal() {
    if (dead || busy || polling || root.hidden || root.ownerDocument.hidden || !data?.auto) return;
    polling = true;
    const start = data;
    try {
      const result = await api.backend.invoke('issuesStatus', {});
      if (dead || busy || data !== start || root.hidden) return;
      const banner = root.querySelector('.iw-newer');
      if (!banner) return;
      banner.querySelector('button').textContent = t('有更新，重读本地记录', 'Updates available. Reload local data');
      if (result.problem || result.revision !== data.revision) {
        if (result.problem) banner.querySelector('button').textContent = t('无法更新状态，重读本地记录', 'Status unavailable. Reload local data');
        banner.hidden = false;
        return;
      }
      if (JSON.stringify(result.auto) === JSON.stringify(data.auto) &&
          JSON.stringify(result.inbox) === JSON.stringify(data.inbox)) {
        banner.hidden = true;
        return;
      }
      const settings = root.querySelector('.cw-issue-settings');
      if (!settings || editing || settings.contains(root.getRootNode().activeElement)) {
        banner.hidden = false;
        return;
      }
      data = { ...data, auto: result.auto, inbox: result.inbox };
      settings.innerHTML = controls(errorLabels());
      banner.hidden = true;
    } catch {
      if (!dead && !busy && data === start && !root.hidden) {
        const banner = root.querySelector('.iw-newer');
        if (banner) {
          banner.hidden = false;
          banner.querySelector('button').textContent = t('无法更新状态，重读本地记录', 'Status unavailable. Reload local data');
        }
      }
    } finally {
      polling = false;
    }
  }
  const timer = setInterval(() => {
    if (data?.auto?.enabled) void checkLocal();
  }, 15000);
  timer.unref?.();
  return {
    leave() {
      generation++;
    },
    open(filter) {
      if (filter === 'attention' && !busy && !editing) {
        if (!data) render();
        void run('issuesList', { start: 0, offset: 0, id: '', filter }, {}, { action: 'filter' });
        return;
      }
      if (!data && !busy) {
        render();
        void run('issuesList');
      } else if (data?.auto?.enabled) void checkLocal();
    },
    dispose() {
      dead = true;
      clearInterval(timer);
      off();
      root.onclick = root.oninput = root.onsubmit = root.onkeydown = null;
    },
  };
}
