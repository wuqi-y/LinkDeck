import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { vault } from '../state/devices.ts';
import type { Channel } from '../state/channel.ts';
import { formatDeviceId } from '../../shared/device-auth.ts';
import { deviceStatus } from './access.tsx';

/**
 * The device the workspace shows, and a menu to switch to another saved one.
 * Switching opens a fresh socket for the new device so nothing from the
 * previous device stays on the page.
 */
export function DeviceSwitcher({ channel, onSwitch, className = '' }: { channel: Channel; onSwitch?: (deviceId: string) => void; className?: string }) {
  const { devices, active } = useStore(vault.store);
  const auth = useStore(channel.store, state => state.auth);
  const connection = useStore(channel.store, state => state.connection);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useLayoutEffect(() => {
    if (!open) return;
    const node = menu.current!, parent = root.current!;
    const align = () => {
      // offsetLeft ignores the entrance animation and the translation applied by the last resize.
      const left = parent.getBoundingClientRect().left + node.offsetLeft;
      const right = document.documentElement.clientWidth - node.offsetWidth - 12;
      node.style.translate = `${Math.max(12, Math.min(left, right)) - left}px`;
    };
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard, true);
    root.current?.querySelector<HTMLElement>('[aria-checked=true], [role^=menuitem]')?.focus();
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', keyboard, true); };
  }, [open]);
  const current = devices.find(device => device.id === active);
  const status = deviceStatus(active ? auth[active] : undefined, connection);
  const choose = (deviceId: string) => {
    setOpen(false);
    if (deviceId === active) return;
    vault.activate(deviceId);
    onSwitch?.(deviceId);
    channel.restart();
  };
  const name = current?.name || (active ? formatDeviceId(active) : '未选择客户端');
  const label = `当前客户端：${name}${active ? `（${formatDeviceId(active)}）` : ''} · ${status.label}`;
  return <div className={`ld-switcher ${className}`} ref={root}>
    <button ref={trigger} type="button" className="ld-switcher-trigger" aria-haspopup="menu" aria-expanded={open} aria-controls={id}
      aria-label={label} title={label} onClick={() => setOpen(value => !value)}>
      <span className={status.tone === 'checking' && connection !== 'offline' ? 'ld-loading-spinner' : `ld-dot ${status.tone}`} aria-hidden="true" />
      <span className="ld-switcher-name">{name}</span>
      <svg className="ld-chevron" viewBox="0 0 24 24" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
    </button>
    {open && <div id={id} ref={menu} className="ld-switcher-menu" role="menu" aria-label="切换客户端">
      <p className="ld-menu-label">切换客户端</p>
      {devices.map(device => <button key={device.id} type="button" role="menuitemradio" aria-checked={device.id === active} className="ld-menu-item" onClick={() => choose(device.id)}>
        <span className="ld-menu-text"><strong>{device.name || formatDeviceId(device.id)}</strong><small>{formatDeviceId(device.id)}{device.id === active ? ` · ${status.label}` : ''}</small></span>
        {device.id === active && <svg className="ld-check" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>}
      </button>)}
      <button type="button" role="menuitem" className="ld-menu-item ld-menu-manage" onClick={() => { setOpen(false); navigate('/'); }}>
        <span className="ld-menu-text"><strong>管理客户端</strong><small>添加、删除或更新设备密码</small></span>
      </button>
    </div>}
  </div>;
}
