import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { errorCode, errorMessage } from '../shared/errors.ts';
import { normalizeDeviceId, validateSecret } from '../shared/device-auth.ts';
import { hashSecret } from '../shared/device-crypto.ts';

interface Claim { secret: string; firstSeen: number; lastSeen: number }
interface RegistryOptions { file?: string | null; now?: () => number; maxAge?: number; limit?: number }

export class DeviceConflictError extends Error {
  constructor() { super('设备 ID 已被其他设备占用'); }
}

/**
 * First come, first served ownership of device IDs. The first Client to use an
 * ID binds it to a secret only that installation holds; a different machine that
 * produces the same ID (a cloned disk, a copied config, or plain chance) is told
 * to generate a new one instead of silently taking over the original's traffic.
 * Only a SHA-256 of each secret is written to disk.
 */
export class DeviceRegistry {
  readonly file: string | null;
  private claims = new Map<string, Claim>();
  private now: () => number;
  private maxAge: number;
  private limit: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor({ file = null, now = Date.now, maxAge = 180 * 24 * 60 * 60 * 1000, limit = 10_000 }: RegistryOptions = {}) {
    this.file = file; this.now = now; this.maxAge = maxAge; this.limit = limit;
  }

  static async open(file: string, options: Omit<RegistryOptions, 'file'> = {}) {
    const registry = new DeviceRegistry({ ...options, file });
    let data: unknown;
    try { data = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (errorCode(error) === 'ENOENT') return registry;
      throw new Error(`读取设备登记文件失败（${file}）：${errorMessage(error)}`, { cause: error });
    }
    const devices = (data as { devices?: unknown })?.devices;
    if (!devices || typeof devices !== 'object' || Array.isArray(devices)) throw new Error(`设备登记文件格式无效：${file}`);
    for (const [id, value] of Object.entries(devices)) {
      const claim = value as Partial<Claim>;
      if (!/^[1-9]\d{8}$/.test(id) || typeof claim.secret !== 'string' || !/^[0-9a-f]{64}$/.test(claim.secret)
        || !Number.isSafeInteger(claim.firstSeen) || !Number.isSafeInteger(claim.lastSeen)) throw new Error(`设备登记文件条目无效：${id}`);
      registry.claims.set(id, claim as Claim);
    }
    registry.prune();
    return registry;
  }

  get size() { return this.claims.size; }

  /** Returns false when another installation already owns the ID. */
  claim(deviceId: unknown, secret: unknown): boolean {
    const id = normalizeDeviceId(deviceId);
    if (id !== deviceId) throw new Error('设备 ID 格式无效');
    const digest = hashSecret(validateSecret(secret));
    const now = this.now(), existing = this.claims.get(id);
    if (existing) {
      if (!timingSafeEqual(Buffer.from(existing.secret, 'hex'), Buffer.from(digest, 'hex'))) return false;
      existing.lastSeen = now;
    } else {
      if (this.claims.size >= this.limit) this.prune();
      if (this.claims.size >= this.limit) throw new Error('设备登记数已达上限');
      this.claims.set(id, { secret: digest, firstSeen: now, lastSeen: now });
    }
    this.schedule();
    return true;
  }

  /** IDs unseen for maxAge are released so long-gone installations do not hold them forever. */
  prune() {
    const cutoff = this.now() - this.maxAge;
    for (const [id, claim] of this.claims) if (claim.lastSeen < cutoff) this.claims.delete(id);
  }

  private schedule() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, 1000);
    this.timer.unref?.();
  }

  /** Writes are serialized and atomic (temporary file plus rename), mode 0600. */
  flush() {
    clearTimeout(this.timer); this.timer = undefined;
    const file = this.file;
    if (!file) return Promise.resolve();
    const body = JSON.stringify({ version: 1, devices: Object.fromEntries(this.claims) }, null, 2);
    this.writing = this.writing.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await rename(temporary, file);
    }).catch(error => console.error('保存设备登记失败：', errorMessage(error)));
    return this.writing;
  }
}
