import { healthMessage, watchHealth } from '../shared/health.mjs';

export function mountDaily(wrap, api, showIssues) {
  const box = document.createElement('section');
  box.className = 'cw-daily';
  box.innerHTML =
    '<div class="cw-summary"><strong></strong><span></span><button type="button" aria-expanded="false"></button></div>' +
    '<div class="cw-times"><span></span><button type="button"></button></div><div class="cw-warnings" role="status"></div>' +
    '<form hidden><label><span></span><input type="number" min="1" max="999" step="1" required></label>' +
    '<label><input type="checkbox"><span></span></label><p></p><button class="prw-primary"></button>' +
    '<button type="button"></button></form><small role="status"></small>';
  wrap.querySelector('nav').before(box);
  const at = (sel) => box.querySelector(sel);
  const [toggle, backlog, save, cancel] = box.querySelectorAll('button');
  const form = at('form'),
    count = at('input'),
    noLimit = at('[type=checkbox]');
  const note = at('small');
  let editing,
    status,
    busy = false,
    disposed = false,
    cn = api.locale.startsWith('zh');
  const t = (zh, en) => (cn ? zh : en);
  const time = (ms) =>
    new Date(ms).toLocaleString(cn ? 'zh-CN' : 'en', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  function update(value) {
    status = value;
    box.hidden = !value && value !== null;
    if (box.hidden) return;
    const b = value?.budget;
    const errors = value?.problems ?? ['offline'];
    const mode = value?.longTerm
      ? t('长期跟进', 'Ongoing')
      : value?.grants
        ? t('按次跟进', 'Limited')
        : t('仅跟踪', 'Tracking only');
    at('strong').textContent = value ? mode : t('尚未连接', 'Offline');
    const quota = !b
      ? ''
      : b.limit == null
        ? t('今日已用 ' + b.used + ' 批 · 不限', 'Today ' + b.used + ' batches · unlimited')
        : t('今日 ' + b.used + ' / ' + b.limit + ' 批', b.used + ' / ' + b.limit + ' batches today');
    at('.cw-summary span').textContent = b
      ? quota + ' · ' + t('待投递 ' + value.pending + ' 项', value.pending + ' pending')
      : '';
    const info = [];
    if (value?.lastCheck) info.push(t('最近检查 ', 'Last check ') + time(value.lastCheck));
    if (value?.lastSentAt) info.push(t('最近投递尝试 ', 'Last attempt ') + time(value.lastSentAt));
    at('.cw-times span').textContent = info.join(' · ');
    backlog.hidden = !value?.catchUp;
    if (!backlog.hidden)
      backlog.textContent = t(
        '查看 ' + value.catchUp + ' 条待核工单',
        'Review issues (' + value.catchUp + ')',
      );
    const text = errors
      .map((e) => healthMessage(e, cn, b?.resetAt))
      .filter(Boolean)
      .join(' ');
    const alerts = at('.cw-warnings');
    if (alerts.textContent !== text) alerts.textContent = text;
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    toggle.textContent = form.hidden ? t('每日限额', 'Daily limit') : t('收起', 'Collapse');
    toggle.disabled = busy || (form.hidden && (!b || !!b.problem));
    at('label span').textContent = t('每天最多投递（批）', 'Batches per day');
    at('label:last-of-type span').textContent = t('不限每日批数', 'No daily limit');
    at('form p').textContent =
      t(
        '所有会话提醒和 PR 分析共享，按本机时间每天零点恢复。',
        'Chat alerts and PR analysis share this limit. It resets at local midnight. ',
      ) +
      (noLimit.checked
        ? t('不限批数可能增加模型费用。', 'Unlimited delivery may increase model costs.')
        : t(
            '达到限额后保留待办，次日重新核对。批数不等于金额。',
            'Extra items are rechecked the next day. This is not a spending cap.',
          )) +
      t('保存不会开通新权限。', ' Saving grants no new permissions.');
    count.disabled = busy || noLimit.checked;
    noLimit.disabled = busy;
    save.disabled = busy || !b || !!b.problem;
    cancel.disabled = busy;
    save.textContent = noLimit.checked ? t('确认不限批数', 'Confirm unlimited') : t('保存限额', 'Save limit');
    cancel.textContent = t('取消', 'Cancel');
  }
  box.hidden = true;
  const health = watchHealth(api, update, 8000);
  function close() {
    form.hidden = true;
    update(status);
    toggle.focus();
  }
  backlog.onclick = showIssues;
  cancel.onclick = close;
  toggle.onclick = () => {
    if (!form.hidden) return close();
    const b = status.budget;
    editing = b.revision;
    count.value = String(b.limit ?? 20);
    noLimit.checked = b.limit == null;
    form.hidden = false;
    note.textContent = '';
    update(status);
    (noLimit.checked ? noLimit : count).focus();
  };
  noLimit.onchange = () => update(status);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy || form.hidden || !status || !form.reportValidity()) return;
    const limit = noLimit.checked ? null : count.valueAsNumber;
    busy = true;
    update(status);
    try {
      const result = await api.backend.invoke('setDaily', { limit, revision: editing, confirm: true });
      if (disposed) return;
      if (!result?.budget) {
        if (result?.problem === 'stale') form.hidden = true;
        note.textContent =
          result?.problem === 'stale'
            ? t('设置已变动，请重新打开核对。', 'Settings changed. Reopen to review.')
            : t('未能保存，请核对设置。', 'Could not save. Review the settings.');
        return;
      }
      health.updated(result);
      form.hidden = true;
      note.textContent = t('已保存，今日已用批数保留。', 'Saved. Today’s usage is unchanged.');
    } catch {
      if (!disposed) note.textContent = t('未收到回执，请重新核对。', 'No receipt. Verify the setting.');
    } finally {
      busy = false;
      if (!disposed) {
        update(status);
        if (form.hidden) toggle.focus();
      }
    }
  };
  const off = api.onLocaleChange((locale) => {
    cn = locale.startsWith('zh');
    note.textContent = '';
    update(status);
  });
  return () => {
    disposed = true;
    health.stop();
    off();
    box.remove();
  };
}
