export function healthMessage(code, cn, resetAt) {
  const t = (zh, en) => (cn ? zh : en);
  const reset = resetAt
    ? new Date(resetAt).toLocaleString(cn ? 'zh-CN' : 'en', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : '';
  return {
    offline: t(
      '暂时连不上贡献跟进。请检查插件和本机服务。',
      'Contribution Watch is unavailable. Check the plugin and local Host.',
    ),
    storage: t(
      '无法读写本地记录。请核对后再开启投递。',
      'Cannot access local records. Check storage before resuming.',
    ),
    account: t(
      '账号或访问权限发生变化，请核对 GitHub 登录和仓库权限。',
      'Check your GitHub account and repository access.',
    ),
    uncertain: t(
      '投递回执不明，已暂停相关推送。请先核对收件会话。',
      'Delivery is unconfirmed. Check the receiving chat before resuming.',
    ),
    blocked: t(
      '部分投递已暂停。请在对应 PR 或工单中核对。',
      'Some deliveries are paused. Check the affected PR or issue.',
    ),
    full: t(
      '跟踪中的 PR 已满 20 条，新 PR 暂缓收录。',
      'All 20 active PR slots are in use. Discovery is on hold.',
    ),
    sync: t('部分检查未成功，请查看对应项目的同步状态。', 'Some checks failed. Review their sync status.'),
    stale: t(
      '检查超过预定时间，请核对自动跟进是否正常。',
      'Checks are overdue. Review the automatic tracking settings.',
    ),
    exhausted: t(
      '原有授权次数已用完。可在对应项目改用长期跟进。',
      'A previous grant ran out. You can opt into ongoing follow-up.',
    ),
    budget: t(
      '今日批数已用完。待办会保留，' + reset + ' 恢复额度。',
      'Daily limit reached. Pending items are kept. Resets ' + reset + '.',
    ),
  }[code];
}

// A stalled backend may never reply. Do not accumulate overlapping requests.
export function watchHealth(api, render, period) {
  let stopped = false,
    inFlight = false,
    timeout,
    seq = 0;
  async function check() {
    if (stopped || inFlight) return;
    inFlight = true;
    const request = ++seq;
    const offline = () => {
      if (!stopped && seq === request) render(null);
    };
    timeout = setTimeout(offline, 12000);
    try {
      const status = await api.backend.invoke('followStatus', {});
      if (!stopped && seq === request) render(status?.budget ? status : null);
    } catch {
      offline();
    } finally {
      clearTimeout(timeout);
      inFlight = false;
    }
  }
  const timer = setInterval(check, period);
  void check();
  return {
    updated(value) {
      seq++;
      if (!stopped) render(value);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(timeout);
    },
  };
}
