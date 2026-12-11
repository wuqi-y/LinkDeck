import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createPublicKey } from 'node:crypto';
import { prepareRelease, publishR2, validateReleaseTarget, type ReleaseStore } from './r2-publish.ts';
import { r2Store } from './r2-store.ts';
import { updateBaseUrl } from '../shared/updates.ts';
import { compareVersions, verifyIndex } from '../client/update/manifest.ts';
import { generateReleaseNotes, releaseChanges } from './release-notes.ts';

export function releaseArguments(args: string[]) {
  let notesPath = '', artifacts = '', target = 'auto', dryRun = false;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (seen.has(arg)) throw new Error(`发布参数重复：${arg}`);
    seen.add(arg);
    if (arg === '--dry-run') { dryRun = true; continue; }
    if (!['--notes', '--artifacts', '--target'].includes(arg) || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('用法：npm run release:r2 [-- [--notes <说明文件>] [--artifacts <产物目录>] [--target auto|all|mac-x64|mac-arm64|win-x64] [--dry-run]]');
    }
    const value = args[++i];
    if (arg === '--notes') notesPath = value;
    else if (arg === '--artifacts') artifacts = value;
    else target = value;
  }
  validateReleaseTarget(target);
  return { notesPath, artifacts, target, dryRun };
}

export async function runRelease(args: string[], { root = process.cwd(), env = process.env, storeFactory = r2Store,
  generateNotes = generateReleaseNotes, changes = releaseChanges, verifyPublic, log = console.log }: {
  root?: string; env?: NodeJS.ProcessEnv; storeFactory?: (env: NodeJS.ProcessEnv) => ReleaseStore;
  generateNotes?: typeof generateReleaseNotes; changes?: typeof releaseChanges;
  verifyPublic?: Parameters<typeof publishR2>[0]['verifyPublic']; log?: (message: string) => void;
} = {}) {
  const { notesPath, artifacts, target, dryRun } = releaseArguments(args);
  if (!verifyPublic) updateBaseUrl();
  const { version } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  compareVersions(version, version);
  const privatePath = env.LINKDECK_UPDATE_PRIVATE_KEY || resolve(homedir(), '.config/linkdeck/update-private.pem');
  const [privateKey, publicKey] = await Promise.all([
    readFile(privatePath, 'utf8'), readFile(resolve(root, 'electron/update-public-key.pem'), 'utf8'),
  ]);
  const signingPublicKey = createPublicKey(privateKey);
  if (signingPublicKey.asymmetricKeyType !== 'ed25519') throw new Error('发布私钥必须为 Ed25519');
  if (signingPublicKey.export({ type: 'spki', format: 'pem' }) !== createPublicKey(publicKey).export({ type: 'spki', format: 'pem' })) {
    throw new Error('更新签名公私钥不匹配，已停止发布');
  }
  const store = storeFactory(env), existing = await store.getIndex();
  const current = existing ? verifyIndex(existing.data, publicKey).releases[0] : undefined;
  if (current && compareVersions(version, current.version) < 0) throw new Error('package.json 版本低于已发布版本，不能倒退');
  const sameVersion = current?.version === version ? current : undefined;
  log(`准备发布 LinkDeck ${version}，目标 ${target}${dryRun ? '（预检查，不上传）' : ''}`);
  const prepared = await prepareRelease({ version, artifacts: resolve(root, artifacts || 'release'), target,
    standardLayout: !artifacts, now: sameVersion ? new Date(sameVersion.publishedAt) : new Date(),
    notes: notesPath ? await readFile(resolve(root, notesPath), 'utf8') : sameVersion ? sameVersion.notes : async files => {
      log('正在调用模型生成更新总结…');
      const notes = await generateNotes({ version, files, changes: await changes(root, current?.version), env });
      const directory = resolve(root, 'release');
      await mkdir(directory, { recursive: true });
      const file = resolve(directory, `notes-${version}.md`);
      await writeFile(file, notes + '\n');
      log(`更新总结已保存：${file}\n${notes}`);
      return notes;
    } });
  if (sameVersion) log('当前版本沿用已发布的更新说明；已存在的安装包只校验，不覆盖。');
  return publishR2({ ...prepared, store, privateKey, publicKey, dryRun, log, ...(verifyPublic ? { verifyPublic } : {}) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runRelease(process.argv.slice(2));
}
