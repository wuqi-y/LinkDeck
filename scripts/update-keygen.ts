import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';

const privatePath = process.env.LINKDECK_UPDATE_PRIVATE_KEY || resolve(homedir(), '.config/linkdeck/update-private.pem');
const publicPath = resolve('electron/update-public-key.pem');
for (const file of [privatePath, publicPath]) {
  try { await access(file); throw new Error(`密钥文件已存在，不会覆盖：${file}`); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
const pair = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
await mkdir(dirname(privatePath), { recursive: true, mode: 0o700 });
await mkdir(dirname(publicPath), { recursive: true });
await writeFile(privatePath, pair.privateKey, { mode: 0o600, flag: 'wx' });
await writeFile(publicPath, pair.publicKey, { flag: 'wx' });
console.log(`更新签名密钥已初始化。私钥仅保存在：${privatePath}\n公钥：${publicPath}`);
