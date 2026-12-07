import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { prepareRelease, publishR2 } from './r2-publish.ts';
import { r2Store } from './r2-store.ts';

const args = process.argv.slice(2);
let notesPath = '', artifacts = 'release', target = 'all', dryRun = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--dry-run') dryRun = true;
  else if (arg === '--notes' && args[i + 1]) notesPath = args[++i];
  else if (arg === '--artifacts' && args[i + 1]) artifacts = args[++i];
  else if (arg === '--target' && args[i + 1]) target = args[++i];
  else throw new Error('用法：npm run release:r2 -- --notes <更新说明.md> [--artifacts <产物目录>] [--target all|mac-x64|mac-arm64|win-x64] [--dry-run]');
}
if (!notesPath) throw new Error('请通过 --notes 指定本版本的人工更新说明');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const privatePath = process.env.LINKDECK_UPDATE_PRIVATE_KEY || resolve(homedir(), '.config/linkdeck/update-private.pem');
const [privateKey, publicKey, notes] = await Promise.all([
  readFile(privatePath, 'utf8'), readFile('electron/update-public-key.pem', 'utf8'), readFile(notesPath, 'utf8'),
]);
const prepared = await prepareRelease({ version, notes, artifacts: resolve(artifacts), target });
await publishR2({ ...prepared, store: r2Store(), privateKey, publicKey, dryRun });
