import type { Usage } from './types.ts';
import { errorMessage } from '../../shared/errors.ts';
const names: Record<string, string> = { 'Gemini Models': 'Gemini 模型', 'Claude and GPT models': 'Claude 和 GPT 模型' };

export function resetLabel(resetAt: number | null, now = Date.now()) {
  if (resetAt === null) return '暂无重置时间';
  const minutes = Math.ceil((resetAt - now) / 60_000);
  if (minutes <= 0) return '已到重置时间，等待 App 更新';
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  const parts = days ? [`${days} 天`, ...(hours ? [`${hours} 小时`] : [])]
    : [...(hours ? [`${hours} 小时`] : []), ...(minutes % 60 ? [`${minutes % 60} 分钟`] : [])];
  return parts.join(' ') + '后重置';
}

export function usagePanel(container: HTMLElement, load: (refresh: boolean) => Promise<Usage>) {
  const content = document.createElement('div'); content.className = 'usage-content';
  const status = document.createElement('p'); status.className = 'usage-status'; status.setAttribute('role', 'status');
  const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '刷新用量';
  retry.className = 'usage-refresh'; retry.setAttribute('role', 'menuitem'); retry.tabIndex = -1;
  container.append(content, status, retry);
  let version = 0, active = false, working = false, timer: ReturnType<typeof setInterval> | undefined;
  function draw(data: Usage) {
    content.replaceChildren();
    if (!data.groups.length) {
      const empty = document.createElement('p'); empty.textContent = '本机暂无用量信息'; content.append(empty);
    }
    for (const group of data.groups) {
      const section = document.createElement('section'); section.className = 'usage-group';
      const title = document.createElement('h3'); title.textContent = names[group.name] || group.name; section.append(title);
      for (const bucket of group.buckets) {
        const row = document.createElement('div'); row.className = 'usage-row';
        const label = document.createElement('span'); label.textContent = bucket.window === 'weekly' ? '周限额'
          : bucket.window === '5h' ? '5 小时限额' : bucket.name;
        const value = document.createElement('span'); value.className = 'usage-value';
        value.textContent = bucket.remaining === null ? '暂不可用' : `${Math.round(bucket.remaining * 100)}% 剩余`;
        const reset = document.createElement('span'); reset.className = 'usage-reset'; reset.textContent = resetLabel(bucket.resetAt);
        if (bucket.resetAt !== null) reset.title = new Date(bucket.resetAt).toLocaleString('zh-CN');
        row.append(label, value, reset);
        if (bucket.remaining !== null) {
          const meter = document.createElement('meter'); meter.min = 0; meter.max = 1; meter.value = bucket.remaining;
          meter.setAttribute('aria-label', (names[group.name] || group.name) + ' · ' + label.textContent + '剩余'); row.append(meter);
        }
        section.append(row);
      }
      content.append(section);
    }
    if (data.plan) { const plan = document.createElement('p'); plan.className = 'usage-plan'; plan.textContent = data.plan; content.append(plan); }
    status.textContent = '更新于 ' + new Date(data.updatedAt).toLocaleString('zh-CN');
  }
  async function read(refresh = false) {
    if (!active || working) return;
    const current = version;
    // Keep keyboard focus in the submenu while the request is in flight.
    working = true; retry.setAttribute('aria-disabled', 'true');
    status.textContent = refresh ? '正在通过 Antigravity 更新…' : '正在读取本机用量…';
    try {
      const data = await load(refresh);
      if (active && current === version) draw(data);
    } catch (error) {
      if (active && current === version) status.textContent = '用量同步失败：' + errorMessage(error);
    } finally {
      if (current === version) { working = false; retry.setAttribute('aria-disabled', 'false'); }
    }
  }
  retry.onclick = event => { event.stopPropagation(); void read(true); };
  return {
    async open() {
      active = true;
      const current = ++version;
      // Show the existing cache immediately, then ask the App to refresh once.
      await read();
      if (!active || current !== version) return;
      await read(true);
      if (active && current === version) timer = setInterval(() => { if (!document.hidden) void read(); }, 15_000);
    },
    close() { active = false; version++; working = false; clearInterval(timer); },
  };
}
