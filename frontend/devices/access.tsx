import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { vault } from '../state/devices.ts';
import type { Channel, DeviceAuth } from '../state/channel.ts';
import { formatDeviceId, type DeviceAuthStatus } from '../../shared/device-auth.ts';

export interface HomeState { from?: string; notice?: string }

/** Workspace pages need a device picked on the home page; a reload always starts there. */
export function RequireDevice({ children }: { children: ReactNode }) {
  const active = useStore(vault.store, state => state.active);
  const location = useLocation();
  if (!active) return <Navigate to="/" replace state={{ from: location.pathname + location.search } satisfies HomeState} />;
  return children;
}

/** A refused password sends the page back to the device list, which offers to fix it. */
export function useDeviceAccess(channel: Channel) {
  const navigate = useNavigate();
  const authenticated = useStore(channel.store, state => state.authenticated);
  const active = useStore(vault.store, state => state.active);
  const reason = useStore(channel.store, state => active ? state.auth[active]?.reason : undefined);
  useEffect(() => {
    if (authenticated !== false || !active) return;
    vault.activate(null);
    navigate('/', { replace: true, state: { notice: `${formatDeviceId(active)}：${reason || '设备密码不正确，请更新密码'}` } satisfies HomeState });
  }, [authenticated, active, reason, navigate]);
}

export type Tone = 'online' | 'offline' | 'checking' | 'error';
export function deviceStatus(auth: DeviceAuth | undefined, connection: string): { tone: Tone; label: string } {
  if (connection !== 'online') return { tone: 'checking', label: connection === 'connecting' ? '正在连接服务' : '服务未连接' };
  const labels: Record<DeviceAuthStatus, [Tone, string]> = {
    checking: ['checking', '正在验证'], ok: ['online', '在线'], offline: ['offline', '离线'],
    denied: ['error', '密码错误'], locked: ['error', '暂时锁定'], kicked: ['error', '已被断开'], blocked: ['error', '已被禁止'],
  };
  const [tone, label] = labels[auth?.status ?? 'checking'] ?? labels.checking;
  return { tone, label };
}
