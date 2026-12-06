// Browser-safe device identity rules shared by the Client, Server and Web.
// Hashing lives in device-crypto.ts so the Web bundle never pulls in node:crypto.

/** Nine digits, never starting with 0, so an ID survives being typed or read aloud. */
export const DEVICE_ID_PATTERN = /^[1-9]\d{8}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
/** Devices one Web page may hold credentials for at the same time. */
export const MAX_AUTH_DEVICES = 16;
/**
 * `kicked`: the device owner disconnected this browser; it may enter again.
 * `blocked`: the owner blocked this browser, for a while or until unblocked.
 */
export type DeviceAuthStatus = 'checking' | 'ok' | 'offline' | 'denied' | 'locked' | 'kicked' | 'blocked';
export interface DeviceCredential { deviceId: string; password: string }
export interface Verifier { salt: string; hash: string }

/** Accepts the grouped form people copy ("123 456 789" or "123-456-789"). */
export function normalizeDeviceId(input: unknown): string {
  if (typeof input !== 'string' || input.length > 32) throw new Error('设备 ID 格式无效');
  const id = input.replace(/[\s-]/g, '');
  if (!DEVICE_ID_PATTERN.test(id)) throw new Error('设备 ID 应为 9 位数字');
  return id;
}

export function formatDeviceId(id: string) {
  return /^\d{9}$/.test(id) ? `${id.slice(0, 3)} ${id.slice(3, 6)} ${id.slice(6)}` : id;
}

export function validatePassword(input: unknown): string {
  if (typeof input !== 'string' || input.length < PASSWORD_MIN_LENGTH || input.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`设备密码需为 ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} 个字符`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) throw new Error('设备密码不能包含控制字符');
  if (input.trim() !== input) throw new Error('设备密码首尾不能有空格');
  return input;
}

const base64url = (value: unknown, bytes: number, name: string) => {
  // Unpadded base64url of `bytes` bytes has exactly this many characters.
  const length = Math.ceil(bytes * 4 / 3);
  if (typeof value !== 'string' || value.length !== length || !/^[\w-]+$/.test(value)) throw new Error(`${name}格式无效`);
  return value;
};
export const validateSecret = (value: unknown) => base64url(value, 32, '设备凭据');
export function validateVerifier(input: unknown): Verifier {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('设备密码校验信息格式无效');
  const { salt, hash } = input as Record<string, unknown>;
  return { salt: base64url(salt, 16, '密码盐值'), hash: base64url(hash, 32, '密码摘要') };
}
