import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { DEVICE_ID_PATTERN } from '../shared/device-auth.ts';
import { randomPassword, randomSecret } from '../shared/device-crypto.ts';

/** What this machine reports about itself. Raw values never leave the Client; only digests do. */
export interface MachineInfo {
  /** OS installation ID: IOPlatformUUID (macOS), MachineGuid (Windows), /etc/machine-id (Linux). */
  machineId: string | null;
  platform: string; arch: string; hostname: string; user: string;
  cpus: string; memory: number; macs: string[];
}
export interface DeviceIdentity {
  deviceId: string;
  /** Proves to the Server that this installation owns deviceId. */
  secret: string;
  password: string;
  /** Digest of the machine the identity was created on; null when the OS has no stable ID. */
  machine: string | null;
}

function run(command: string, args: string[]) {
  return new Promise<string>(resolve => {
    execFile(command, args, { timeout: 3000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout)));
  });
}

export async function readMachineId(platform = process.platform): Promise<string | null> {
  let value = '';
  if (platform === 'darwin') value = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']))?.[1] || '';
  else if (platform === 'win32') value = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(await run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64']))?.[1] || '';
  else for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try { value = (await readFile(file, 'utf8')).trim(); } catch { /* try the next location */ }
    if (value) break;
  }
  return value.trim() || null;
}

export async function machineInfo(): Promise<MachineInfo> {
  const macs = Object.values(os.networkInterfaces()).flat()
    .filter(item => item && !item.internal && item.mac && item.mac !== '00:00:00:00:00:00').map(item => item!.mac);
  let user = '';
  try { user = os.userInfo().username; } catch { /* some containers have no passwd entry */ }
  return {
    machineId: await readMachineId(), platform: process.platform, arch: process.arch, hostname: os.hostname(), user,
    cpus: os.cpus()[0]?.model || '', memory: os.totalmem(), macs: [...new Set(macs)].sort(),
  };
}

/**
 * Stable digest of the OS installation, used to notice a config folder that was
 * copied to (or cloned onto) a different machine. Host name and network cards
 * are left out because they change on the same machine.
 */
export function machineDigest(info: MachineInfo): string | null {
  if (!info.machineId) return null;
  return createHash('sha256').update(`linkdeck-machine-v1\0${info.platform}\0${info.machineId}`).digest('hex');
}

/**
 * Nine digits derived from the machine fingerprint plus fresh randomness:
 * a 256-bit random salt, a UUID, the high-resolution clock and the process ID.
 * The fingerprint keeps IDs of different machines apart even with a weak random
 * source; the salt keeps identical or cloned machines apart. The Server still
 * makes the final call: an ID owned by another installation is refused and the
 * Client draws a new one.
 */
export function generateDeviceId(info: MachineInfo, avoid: Iterable<string> = [], salt = () => randomBytes(32)): string {
  const taken = new Set(avoid);
  for (let attempt = 0; attempt < 64; attempt++) {
    const digest = createHash('sha256')
      .update(JSON.stringify(info)).update(salt()).update(randomUUID())
      .update(`${process.hrtime.bigint()}:${process.pid}:${attempt}`).digest();
    // 2^64 is far larger than 9 * 10^8, so the modulo bias is negligible.
    const id = String(digest.readBigUInt64BE(0) % 900_000_000n + 100_000_000n);
    if (!taken.has(id)) return id;
  }
  throw new Error('无法生成新的设备 ID');
}

export function createIdentity(info: MachineInfo, { password = randomPassword(), avoid = [] as string[] } = {}): DeviceIdentity {
  return { deviceId: generateDeviceId(info, avoid), secret: randomSecret(), password, machine: machineDigest(info) };
}

/**
 * Why a saved identity cannot be reused, or null when it can. A copied config
 * keeps the other machine's ID and password, so both are replaced.
 */
export function identityProblem(saved: Partial<DeviceIdentity>, info: MachineInfo): string | null {
  if (!saved.deviceId || !DEVICE_ID_PATTERN.test(saved.deviceId)) return '尚未生成设备 ID';
  if (!saved.secret || !saved.password) return '设备凭据缺失';
  const current = machineDigest(info);
  if (saved.machine && current && saved.machine !== current) return '配置来自另一台机器';
  return null;
}
