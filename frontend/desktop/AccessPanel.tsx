import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { describeBrowser, formatBrowserId, MAX_KICK_MINUTES, type BlockEntry, type RemoteWeb } from '../../shared/web-access.ts';

const providers: Record<string, string> = { terminal: '终端', agy: 'Antigravity', codex: 'Codex' };
const kindIcons: Record<string, string> = {
  电脑: 'M3 5h18v11H3zM8 20h8M12 16v4',
  手机: 'M7 2h10v20H7zM11 18h2',
  平板: 'M5 2h14v20H5zM11 18h2',
};

export function duration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
  return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}`;
}
const clock = (time: number) => new Date(time).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type Action = { browserId: string; kind: 'kick' | 'block' } | null;
interface Props {
  webs: RemoteWeb[]; blocklist: BlockEntry[]; online: boolean; saving: string | null;
  onKick(browserId: string, minutes: number): Promise<boolean>;
  onBlock(browserId: string, matchFingerprint: boolean): Promise<boolean>;
}

/** Browsers using this device, with a confirm step for disconnecting or blocking each. */
export function WebList({ webs, blocklist, online, saving, onKick, onBlock }: Props) {
  const [action, setAction] = useState<Action>(null);
  const [minutes, setMinutes] = useState('0'), [fingerprint, setFingerprint] = useState(true), [problem, setProblem] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const first = useRef<HTMLInputElement | HTMLButtonElement>(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  // The row may disappear when that browser leaves on its own.
  useEffect(() => { if (action && !webs.some(web => web.browserId === action.browserId)) setAction(null); }, [webs, action]);
  useEffect(() => { if (action) first.current?.focus(); }, [action]);
  const open = (browserId: string, kind: 'kick' | 'block') => { setAction({ browserId, kind }); setMinutes('0'); setFingerprint(true); setProblem(''); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!action) return;
    if (action.kind === 'kick') {
      const value = Number(minutes.trim() || '0');
      if (!Number.isInteger(value) || value < 0 || value > MAX_KICK_MINUTES) { setProblem(`请输入 0–${MAX_KICK_MINUTES} 之间的整数分钟`); return; }
      if (await onKick(action.browserId, value)) setAction(null);
    } else if (await onBlock(action.browserId, fingerprint)) setAction(null);
  };
  if (!webs.length) return <div className="empty-panel"><h3>{online ? '暂无远程访问' : '未连接中转服务'}</h3>
    <p>{online ? '有浏览器用本机设备 ID 和访问密码进入工作区后，会显示在这里。' : '连接中转服务后，这里会实时显示正在使用本机的浏览器。'}</p></div>;
  return <>{webs.map(web => {
    const { browser, os, kind } = describeBrowser(web.info), busy = saving === web.browserId;
    const current = action?.browserId === web.browserId ? action.kind : null;
    const shared = webs.filter(other => other.fingerprint === web.fingerprint).length > 1;
    const lockout = blocklist.find(entry => entry.browserId === web.browserId);
    return <article key={web.browserId} className={'web-row' + (current ? ' is-acting' : '')} aria-label={`${browser} · ${os}`}>
      <div className="web-row-head">
        <span className="web-kind" aria-hidden="true"><svg className="icon" viewBox="0 0 24 24"><path d={kindIcons[kind] || kindIcons.电脑} /></svg></span>
        <div className="web-row-title">
          <strong>{browser} · {os}</strong>
          <small>Web ID <code title={web.browserId}>{formatBrowserId(web.browserId)}</code>{web.connections > 1 ? ` · ${web.connections} 个标签页` : ''}</small>
        </div>
        <div className="web-row-actions">
          <button type="button" className="btn-ghost mini-btn" disabled={Boolean(saving) || current === 'kick'} aria-expanded={current === 'kick'} onClick={() => open(web.browserId, 'kick')}>断开</button>
          <button type="button" className="btn-danger-subtle mini-btn" disabled={Boolean(saving) || current === 'block'} aria-expanded={current === 'block'} onClick={() => open(web.browserId, 'block')}>拉黑</button>
        </div>
      </div>
      <dl className="web-facts">
        <div>
          <dt>IP 地址</dt>
          <dd className="web-ip">
            <code>{web.ip}</code>
            {web.ipLocation ? <span className="web-ip-location">{web.ipLocation}</span> : null}
          </dd>
        </div>
        <div><dt>设备</dt><dd>{[kind, web.info.screen, web.info.cores ? `${web.info.cores} 核` : '', web.info.memory ? `≥${web.info.memory} GB 内存` : ''].filter(Boolean).join(' · ')}</dd></div>
        <div><dt>语言 / 时区</dt><dd>{[web.info.language, web.info.timezone].filter(Boolean).join(' · ') || '未上报'}</dd></div>
        <div><dt>已连接</dt><dd title={clock(web.since)}>{duration(now - web.since)}</dd></div>
        <div className="web-fact-wide"><dt>正在查看</dt><dd>{web.sessions.length ? web.sessions.map(session => `${providers[session.provider] || session.provider}「${session.title}」`).join('、') : '会话列表'}</dd></div>
        <div className="web-fact-wide"><dt>浏览器指纹</dt><dd><code>{web.fingerprint}</code>{shared ? <span className="web-warn">与另一个在线浏览器相同</span> : null}</dd></div>
        <div className="web-fact-wide"><dt>User-Agent</dt><dd className="web-ua" title={web.info.userAgent}>{web.info.userAgent || '未上报'}</dd></div>
      </dl>
      {lockout ? <p className="web-note">此浏览器在黑名单中，正在断开…</p> : null}
      {current ? <form className="web-action" onSubmit={event => void submit(event)}>
        {current === 'kick' ? <>
          <label className="web-action-field">断开后禁止重连
            <input ref={first as Ref<HTMLInputElement>} type="number" inputMode="numeric" min={0} max={MAX_KICK_MINUTES} step={1} value={minutes} onChange={event => { setMinutes(event.target.value); setProblem(''); }} aria-describedby={`kick-note-${web.browserId}`} />
            分钟
          </label>
          <small id={`kick-note-${web.browserId}`}>0 表示断开后对方可以立刻重新进入；大于 0 时，这段时间内此浏览器无法连接本机。</small>
        </> : <>
          <label className="switch-row web-action-check"><input type="checkbox" checked={fingerprint} onChange={event => setFingerprint(event.target.checked)} />同时拦截指纹相同的浏览器</label>
          <small>默认开启。指纹在普通窗口和无痕窗口中相同，清除浏览器数据后也不变，所以无痕窗口同样会被拦截。同型号、同系统的手机指纹可能相同，会被一并拦截，包括你自己的设备。取消勾选则只按 Web ID 拦截，对方换用无痕窗口后不再匹配。</small>
        </>}
        {problem ? <p className="error" role="alert">{problem}</p> : null}
        <div className="web-action-buttons">
          <button type="submit" className={current === 'kick' ? 'primary' : 'btn-danger'} disabled={busy} aria-busy={busy}>{busy ? '处理中…' : current === 'kick' ? '确认断开' : '确认拉黑'}</button>
          <button ref={current === 'block' ? first as Ref<HTMLButtonElement> : undefined} type="button" className="btn-ghost" disabled={busy} onClick={() => setAction(null)}>取消</button>
        </div>
      </form> : null}
    </article>;
  })}</>;
}

/** Permanent blocks and running lockouts, each removable. */
export function BlockList({ entries, saving, onUnblock }: { entries: BlockEntry[]; saving: string | null; onUnblock(id: string): void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  if (!entries.length) return <p className="web-list-empty">黑名单为空</p>;
  return <>{[...entries].sort((a, b) => b.createdAt - a.createdAt).map(entry => <article key={entry.id} className="web-row block-row">
    <div className="web-row-head">
      <div className="web-row-title">
        <strong>{entry.label || '未知浏览器'}</strong>
        <small>Web ID <code title={entry.browserId}>{formatBrowserId(entry.browserId)}</code>{entry.ip ? ` · ${entry.ip}` : ''}{entry.ipLocation ? ` (${entry.ipLocation})` : ''}</small>
      </div>
      <div className="web-row-actions">
        <button type="button" className="btn-ghost mini-btn" disabled={Boolean(saving)} aria-busy={saving === entry.id} onClick={() => onUnblock(entry.id)}>{entry.until === null ? '解除拉黑' : '提前解除'}</button>
      </div>
    </div>
    <p className="block-meta">
      <span className={'status-pill ' + (entry.until === null ? 'error' : 'connecting')}>{entry.until === null ? '已拉黑' : `禁止重连 · 剩余 ${duration(entry.until - now)}`}</span>
      {entry.fingerprint ? <span className="web-chip" title={entry.fingerprint}>含浏览器指纹</span> : null}
      <span>{clock(entry.createdAt)} 添加{entry.until !== null ? `，${clock(entry.until)} 结束` : ''}</span>
    </p>
  </article>)}</>;
}
