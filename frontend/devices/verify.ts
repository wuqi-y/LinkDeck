import { createChannel, homeEnvironment, type ChannelEnvironment, type DeviceAuth } from '../state/channel.ts';
import type { DeviceCredential } from '../../shared/device-auth.ts';

/**
 * Proves one device password on a short-lived socket before it is saved, so a
 * typo never lands in the browser's device list. Resolves with the Server's
 * answer: `ok`, `offline` (saved and verified once the device returns),
 * `denied`, `locked` or `blocked`.
 */
export function verifyDevice(credential: DeviceCredential, env: Pick<ChannelEnvironment, 'socket' | 'browser'> = homeEnvironment, timeout = 15_000) {
  return new Promise<DeviceAuth>((resolve, reject) => {
    const channel = createChannel({ socket: env.socket, browser: env.browser, credentials: () => [credential], probe: true });
    let settled = false;
    const finish = (value: DeviceAuth | null, error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); unsubscribe(); unlisten(); channel.stop();
      if (error) reject(error); else resolve(value!);
    };
    const timer = setTimeout(() => finish(null, new Error('验证超时，请检查网络后重试')), timeout);
    const unsubscribe = channel.store.subscribe((state, previous) => {
      const result = state.auth[credential.deviceId];
      if (result && result.status !== 'checking') finish(result);
      else if (state.connection === 'offline' && previous.connection !== 'offline') finish(null, new Error('无法连接中转服务，请检查网络后重试'));
    });
    const unlisten = channel.subscribe(message => { if (message.type === 'error') finish(null, new Error(String(message.error))); });
    channel.start();
  });
}
