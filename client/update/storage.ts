import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { errorCode } from '../../shared/errors.ts';
import type { UpdatePreferences } from '../../shared/updates.ts';

export class UpdateSettings {
  value: UpdatePreferences = { autoCheck: true };
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}
  async read() {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as UpdatePreferences | null;
      if (typeof value?.autoCheck !== 'boolean') throw new Error('更新设置文件格式无效');
      this.value = { autoCheck: value.autoCheck };
    } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  save(patch: Partial<UpdatePreferences>) {
    const task = this.pending.then(async () => {
      const next = { ...this.value, ...patch };
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      // Older clients require these keys when reading settings after a rollback.
      await writeFile(`${this.file}.tmp`, JSON.stringify({ ...next, lastPromptVersion: '', lastPromptAt: 0 }), { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
      this.value = next;
    });
    // Keep the queue usable after failure; the caller still receives the rejection.
    this.pending = task.catch(() => {});
    return task;
  }
}
