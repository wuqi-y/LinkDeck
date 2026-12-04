import { errorCode } from '../shared/errors.ts';
import { randomBytes } from 'node:crypto';
import { access, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const envPath = path.join(root, '.env');
try {
  await access(envPath);
  console.log('.env 已存在，保留已有密钥。');
} catch (error) {
  if (errorCode(error) !== 'ENOENT') throw error;
  const secret = () => randomBytes(32).toString('base64url');
  await writeFile(envPath, `HOST=127.0.0.1\nPORT=8787\nCLIENT_TOKEN=${secret()}\nWEB_TOKEN=${secret()}\nCLIENT_SERVER_URL=http://127.0.0.1:8787\n`, { mode: 0o600, flag: 'wx' });
  console.log('已生成 .env（权限 0600）。密钥不输出到日志。');
}
if (process.argv.includes('--server-only')) {
  console.log('Server 配置完成。远程部署请先配置 HTTPS 反向代理和 PUBLIC_ORIGIN。');
  process.exit(0);
}
for (const [command, args] of [
  [process.env.PYTHON || 'python3', ['-m', 'venv', '.venv']],
  [path.join(root, '.venv/bin/python'), ['-m', 'pip', 'install', '-r', 'client/bridge/requirements.txt']],
] as [string, string[]][]) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log('配置完成。按 README 启用 iTerm2 Python API 后，可分别启动 server 和 client。');
