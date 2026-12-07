import { compareVersions, updateFile, verifyIndex } from './manifest.ts';
import { errorMessage } from '../../shared/errors.ts';
import type { ReleaseEntry, ReleaseFile, ReleaseIndex, UpdateState } from '../../shared/updates.ts';
import type { UpdateSettings } from './storage.ts';

export const STARTUP_CHECK_MS = 15_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const PROMPT_INTERVAL_MS = 24 * 60 * 60 * 1000;
export interface UpdateBackend {
  download(release: ReleaseEntry, file: ReleaseFile, progress: (transferred: number, total: number) => void): Promise<void>;
  verify(): Promise<void>;
  install(): Promise<void>;
}
export interface UpdateOptions {
  version: string; platform: string; arch: string; enabled: boolean;
  settings: UpdateSettings; readIndex(): Promise<Uint8Array>; publicKey(): Promise<string>; backend: UpdateBackend;
  publish(state: UpdateState): void;
  confirmDownload(release: ReleaseEntry): Promise<boolean>;
  confirmInstall(release: ReleaseEntry): Promise<boolean>;
  now?: () => number;
}
export class ClientUpdater {
  private state: UpdateState;
  private index: ReleaseIndex | null = null;
  private reading: Promise<ReleaseIndex> | null = null;
  private started = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private prompting = false;
  private installing = false;
  private now: () => number;
  constructor(private options: UpdateOptions) {
    this.now = options.now || Date.now;
    this.state = { status: options.enabled ? 'idle' : 'disabled', currentVersion: options.version, available: null, autoCheck: true,
      progress: null, lastCheckedAt: null, error: options.enabled ? null : '当前为开发模式或不支持自动更新的平台，请使用正式安装版。' };
  }
  getState = (): UpdateState => structuredClone(this.state);
  private patch(value: Partial<UpdateState>) { Object.assign(this.state, value); this.options.publish(this.getState()); }
  fail = (error: unknown) => { this.patch({ status: 'error', error: errorMessage(error) }); };
  async start() {
    if (this.started) return;
    await this.options.settings.read();
    this.started = true;
    this.patch({ autoCheck: this.options.settings.value.autoCheck });
    this.schedule();
  }
  stop() {
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    this.timer = null; this.interval = null;
  }
  private schedule() {
    this.stop();
    if (!this.options.enabled || !this.state.autoCheck) return;
    const run = () => { void this.check(false).catch(error => console.warn('自动检查更新失败：', errorMessage(error))); };
    this.timer = setTimeout(run, STARTUP_CHECK_MS);
    this.interval = setInterval(run, CHECK_INTERVAL_MS);
    this.timer.unref(); this.interval.unref();
  }
  async setAutoCheck(value: unknown) {
    if (typeof value !== 'boolean') throw new Error('自动检查开关必须是布尔值');
    await this.options.settings.save({ autoCheck: value });
    this.patch({ autoCheck: value }); this.schedule(); return this.getState();
  }
  private loadIndex() {
    if (this.reading) return this.reading;
    this.reading = (async () => {
      const [bytes, key] = await Promise.all([this.options.readIndex(), this.options.publicKey()]);
      const index = verifyIndex(bytes, key);
      // Do not let an older response replace a newer verified in-memory feed.
      if (this.index && compareVersions(index.releases[0].version, this.index.releases[0].version) < 0) throw new Error('更新索引发生版本倒退');
      this.index = index; return index;
    })().finally(() => { this.reading = null; });
    return this.reading;
  }
  private systemReleases(index: ReleaseIndex) {
    // Platforms ship independently; only expose releases and files for this runtime after verifying the full index.
    const { platform, arch } = this.options;
    return index.releases.map(release => ({ ...release, files: release.files.filter(file => file.platform === platform && file.arch === arch) }))
      .filter(release => release.files.length > 0);
  }
  async history() { return structuredClone(this.systemReleases(await this.loadIndex())); }
  async check(manual = true) {
    if (!this.options.enabled) return this.getState();
    if (['checking', 'downloading', 'verifying', 'ready', 'installing'].includes(this.state.status)) return this.getState();
    this.patch({ status: 'checking', error: null, progress: null });
    try {
      const release = this.systemReleases(await this.loadIndex()).find(item => item.available);
      if (!release) {
        this.patch({ status: 'unavailable', available: null, lastCheckedAt: this.now() });
        return this.getState();
      }
      const comparison = compareVersions(release.version, this.options.version);
      // An installed build may lead the published feed. There is nothing to update;
      // loadIndex still rejects feed rollback, and download still forbids downgrades.
      if (comparison <= 0) {
        this.patch({ status: 'current', available: null, lastCheckedAt: this.now() });
      } else {
        updateFile(release, this.options.platform, this.options.arch);
        this.patch({ status: 'available', available: release, lastCheckedAt: this.now() });
        const prefs = this.options.settings.value;
        // Turning the switch off also suppresses an already-running background check's dialog.
        if ((manual || this.state.autoCheck) && !this.prompting && (manual || prefs.lastPromptVersion !== release.version || this.now() - prefs.lastPromptAt >= PROMPT_INTERVAL_MS)) {
          this.prompting = true;
          try {
            await this.options.settings.save({ lastPromptVersion: release.version, lastPromptAt: this.now() });
            const download = await this.options.confirmDownload(structuredClone(release));
            if (download && this.state.status === 'available') await this.download();
          } finally { this.prompting = false; }
        }
      }
    } catch (error) { this.fail(error); throw error; }
    return this.getState();
  }
  async download() {
    if (!this.options.enabled) throw new Error('开发模式不允许下载或替换运行时');
    if (['downloading', 'verifying', 'ready', 'installing'].includes(this.state.status)) return this.getState();
    const release = this.state.available;
    if (!release || !['available', 'error'].includes(this.state.status)) throw new Error('请先检查可用更新');
    if (compareVersions(release.version, this.options.version) <= 0) throw new Error('拒绝安装相同或更旧的版本');
    this.patch({ status: 'downloading', progress: null, error: null });
    let lastProgress = 0;
    try {
      await this.options.backend.download(release, updateFile(release, this.options.platform, this.options.arch), (transferred, total) => {
        if (this.now() - lastProgress < 100 && transferred !== total) return;
        lastProgress = this.now(); this.patch({ progress: { transferred, total } });
      });
      this.patch({ status: 'verifying' }); await this.options.backend.verify();
      this.patch({ status: 'ready' }); await this.install();
    } catch (error) { this.fail(error); throw error; }
    return this.getState();
  }
  async install() {
    if (this.installing) return this.getState();
    if (!this.options.enabled || this.state.status !== 'ready' || !this.state.available) throw new Error('更新尚未准备好，不能安装');
    this.installing = true;
    try {
      if (!await this.options.confirmInstall(structuredClone(this.state.available))) return this.getState();
      this.patch({ status: 'verifying', error: null });
      await this.options.backend.verify();
      this.patch({ status: 'installing' }); await this.options.backend.install();
    } catch (error) { this.fail(error); throw error; }
    finally { this.installing = false; }
    return this.getState();
  }
}
