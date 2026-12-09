import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { vault } from '../state/devices.ts';
import type { Channel } from '../state/channel.ts';
import { formatDeviceId } from '../../shared/device-auth.ts';
import { deviceStatus } from './access.tsx';
import { usePresence } from '../ui/presence.ts';
import { useSwipeDismiss } from '../ui/gesture.ts';
import { useIsMobile } from '../ui/viewport.ts';
import { useMedia } from '../ui/preferences.ts';

/**
 * The device the workspace shows, and a menu to switch to another saved one.
 * Desktop: trigger-anchored frosted popover.
 * Mobile portrait: native-style bottom action sheet with backdrop & swipe-down dismiss.
 * Mobile landscape: compact centered frosted modal sheet.
 */
export function DeviceSwitcher({ channel, onSwitch, className = '' }: { channel: Channel; onSwitch?: (deviceId: string) => void; className?: string }) {
  const { devices, active } = useStore(vault.store);
  const auth = useStore(channel.store, state => state.auth);
  const connection = useStore(channel.store, state => state.connection);
  const [open, setOpen] = useState(false);
  const presence = usePresence(open, 170);
  const mobile = useIsMobile(760);
  const portraitSheet = useMedia('(max-width: 760px)');
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useSwipeDismiss({
    target: menu,
    enabled: open && portraitSheet,
    direction: 'down',
    onDismiss: () => setOpen(false),
  });

  useLayoutEffect(() => {
    if (!open || mobile) {
      if (menu.current) menu.current.style.translate = '';
      return;
    }
    const node = menu.current, parent = root.current;
    if (!node || !parent) return;
    const align = () => {
      // offsetLeft ignores the entrance animation and the translation applied by the last resize.
      const left = parent.getBoundingClientRect().left + node.offsetLeft;
      const right = document.documentElement.clientWidth - node.offsetWidth - 12;
      node.style.translate = `${Math.max(12, Math.min(left, right)) - left}px`;
    };
    align();
    window.addEventListener('resize', align);
    window.addEventListener('orientationchange', align);
    return () => {
      window.removeEventListener('resize', align);
      window.removeEventListener('orientationchange', align);
      node.style.translate = '';
    };
  }, [open, mobile]);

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
    {presence.mounted && <>
      <div className="ld-switcher-backdrop" data-state={presence.state} aria-hidden="true" onPointerDown={() => setOpen(false)} />
      <div id={id} ref={menu} className="ld-switcher-menu" data-state={presence.state} inert={!open} role={open ? 'menu' : undefined} aria-label="切换客户端">
        <span className="ld-sheet-handle" aria-hidden="true" />
        <p className="ld-menu-label">切换客户端</p>
        {devices.map(device => <button key={device.id} type="button" role="menuitemradio" aria-checked={device.id === active} className="ld-menu-item" onClick={() => choose(device.id)}>
          <span className="ld-menu-text"><strong>{device.name || formatDeviceId(device.id)}</strong><small>{formatDeviceId(device.id)}{device.id === active ? ` · ${status.label}` : ''}</small></span>
          {device.id === active && <svg className="ld-check" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>}
        </button>)}
        <button type="button" role="menuitem" className="ld-menu-item ld-menu-manage" onClick={() => { setOpen(false); navigate('/'); }}>
          <span className="ld-menu-text"><strong>管理客户端</strong><small>添加、删除或更新设备密码</small></span>
        </button>
      </div>
    </>}
  </div>;
}
