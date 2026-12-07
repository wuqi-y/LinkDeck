import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));

test('unified release runs with only generated assets, ws, and ip2region, without TS or development dependencies', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'remote-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const name of ['server', 'workspace', 'public']) await cp(join(root, 'dist', name), join(directory, 'dist', name), { recursive: true });
  await mkdir(join(directory, 'node_modules'), { recursive: true });
  await cp(dirname(fileURLToPath(import.meta.resolve('ws/package.json'))), join(directory, 'node_modules/ws'), { recursive: true });
  await cp(dirname(fileURLToPath(import.meta.resolve('ip2region/package.json'))), join(directory, 'node_modules/ip2region'), { recursive: true });
  const files = await readdir(join(directory, 'dist'), { recursive: true });
  assert.ok(!files.some(file => /\.(?:tsx?|map)$/.test(file)));
  const server = await readFile(join(directory, 'dist/server/index.mjs'), 'utf8');
  assert.equal(/scripts\/dev-web|source-assets\.ts|from ["'](?:tsx|vite)|import\(["'](?:tsx|vite)/.test(server), false, 'production bundle must not import development dependencies or source assets');
  const { stdout } = await execute(process.execPath, [join(root, 'tests/release/runtime-fixture.mjs'), directory], {
    cwd: directory, env: { PATH: process.env.PATH, NODE_ENV: 'production' }, timeout: 15000,
  });
  assert.match(stdout, /passed without source files or open ports/);
});
