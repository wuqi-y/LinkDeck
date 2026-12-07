import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The iTerm2 bridge exists only on macOS; other systems have no Python tests to run.
const root = fileURLToPath(new URL('..', import.meta.url));
const python = path.join(root, '.venv/bin/python');
if (process.platform !== 'darwin' || !existsSync(python)) {
  console.log(process.platform === 'darwin' ? '跳过 iTerm2 桥接测试：未找到 .venv，请先运行 pnpm run setup' : '跳过 iTerm2 桥接测试：仅在 macOS 上运行');
  process.exit(0);
}
// No shell: the pattern reaches unittest as is on every shell pnpm may use.
const result = spawnSync(python, ['-m', 'unittest', 'discover', '-s', 'tests', '-p', '*_test.py'], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
