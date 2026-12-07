import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from './package-utils.ts';

// Portable CPython, pinned by release and SHA-256. A checkout's .venv contains
// absolute interpreter links and cannot be shipped to another Mac or CPU.
const python = {
  x64: { triple: 'x86_64-apple-darwin', sha256: '1b4d8eec597ff69a3b67946f30622a6c25c6612e6d15aa431b864ebff66ac8a1' },
  arm64: { triple: 'aarch64-apple-darwin', sha256: '9955ac87eff0d561e64920dc46fd8625912d2c2be4a53c66ad80125d6d9fbdb7' },
};

export async function preparePython(directory: string, arch: 'x64' | 'arm64') {
  const { triple, sha256 } = python[arch];
  const name = `cpython-3.12.12+20251120-${triple}-install_only_stripped.tar.gz`;
  const cache = resolve('node_modules/.cache/linkdeck');
  const archive = join(cache, name);
  await mkdir(cache, { recursive: true });
  if (!existsSync(archive)) {
    const temporary = archive + '.tmp';
    try {
      run('/usr/bin/curl', ['--fail', '--location', '--retry', '2', '--max-time', '300', '--output', temporary,
        `https://github.com/astral-sh/python-build-standalone/releases/download/20251120/${encodeURIComponent(name)}`]);
      const digest = createHash('sha256').update(await readFile(temporary)).digest('hex');
      if (digest !== sha256) throw new Error(`Python 下载校验失败：${name}`);
      await cp(temporary, archive);
    } finally { await rm(temporary, { force: true }); }
  }
  if (createHash('sha256').update(await readFile(archive)).digest('hex') !== sha256) throw new Error(`Python 缓存校验失败，请删除后重试：${archive}`);
  await mkdir(directory, { recursive: true });
  run('/usr/bin/tar', ['-xzf', archive, '-C', directory]);
  // Pure Python wheels work for both CPUs; no host-architecture native modules leak in.
  run(process.env.PYTHON || 'python3', ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-compile',
    '--only-binary=:all:', '--platform', 'any', '--implementation', 'py', '--abi', 'none', '--python-version', '3.12',
    '--target', join(directory, 'python/lib/python3.12/site-packages'), '-r', resolve('client/bridge/requirements.txt')]);
  await cp('client/bridge/iterm_bridge.py', join(directory, 'iterm_bridge.py'));
  // Installation is complete. Runtime never invokes pip or compiles extensions.
  for (const unused of ['python/include', 'python/share', 'python/lib/python3.12/site-packages/pip']) {
    await rm(join(directory, unused), { recursive: true, force: true });
  }
  const executable = join(directory, 'python/bin/python3.12');
  run('/usr/bin/lipo', [executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64']);
  if (arch === process.arch) run(executable, ['-I', '-B', '-c', 'import iterm2, google.protobuf, websockets; print("打包 Python 依赖校验通过")']);
}
