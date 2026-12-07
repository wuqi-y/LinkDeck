import type { SavedConfig } from './config.ts';
import type { MachineInfo } from './identity.ts';
import { machineDigest } from './identity.ts';

/** A changed ad-hoc signature may need Keychain approval; it is not a new device. */
export function decryptCredential(value: string | undefined, decrypt: (bytes: Buffer) => string, saved: SavedConfig, machine: MachineInfo) {
  if (!value) return '';
  const digest = machineDigest(machine);
  if (saved.deviceMachine && digest && saved.deviceMachine !== digest) return '';
  try { return decrypt(Buffer.from(value, 'base64')); }
  catch (error) { throw new Error('无法解密已保存的凭据。请允许系统钥匙串访问后重试；原配置和设备身份未修改。', { cause: error }); }
}
