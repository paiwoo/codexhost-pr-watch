import { healthMessage, watchHealth } from '../shared/health.mjs';

// Only aggregate health is shown on the main window, never account or repository data.
export function mount(root, api) {
  const box = document.createElement('aside');
  box.className = 'cw-notice';
  box.hidden = true;
  box.dataset.theme = api.colorScheme;
  box.innerHTML =
    '<button type="button" aria-expanded="false"></button><div hidden><p></p><small></small></div>';
  const button = box.querySelector('button'),
    details = box.querySelector('div');
  root.append(box);
  let value,
    closed = false,
    cn = api.locale.startsWith('zh');
  const t = (zh, en) => (cn ? zh : en);
  function update(data) {
    if (data === undefined) return;
    value = data;
    const reasons = value?.problems ?? ['offline'];
    box.hidden = !reasons.length;
    if (box.hidden) {
      details.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      return;
    }
    const label = t('贡献跟进', 'Contribution Watch');
    button.textContent =
      label +
      ' · ' +
      (value?.pending
        ? t('待投递 ' + value.pending + ' 项', value.pending + ' pending')
        : t('需要核对', 'Needs attention'));
    box.querySelector('p').textContent = reasons
      .map((p) => healthMessage(p, cn, value?.budget.resetAt))
      .join(' ');
    box.querySelector('small').textContent = t(
      '打开插件「贡献跟进」查看详情。',
      'Open Contribution Watch to review.',
    );
  }
  button.onclick = () => {
    details.hidden = !details.hidden;
    button.setAttribute('aria-expanded', String(!details.hidden));
  };
  box.onkeydown = (e) => {
    if (e.key === 'Escape' && !details.hidden) button.click();
  };
  const health = watchHealth(api, update, 60000);
  const language = api.onLocaleChange((locale) => {
    cn = locale.startsWith('zh');
    update(value);
  });
  const theme = api.onColorSchemeChange((scheme) => {
    box.dataset.theme = scheme;
  });
  function dispose() {
    if (closed) return;
    closed = true;
    health.stop();
    language();
    theme();
    box.remove();
  }
  api.signal.addEventListener('abort', dispose, { once: true });
  return dispose;
}
