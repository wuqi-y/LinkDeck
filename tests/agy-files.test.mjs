import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { checkAgyCall } from '../shared/agy.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const git = (root, ...args) => exec('git', ['-C', root, ...args]);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'agy-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'project');
  await mkdir(join(root, 'src'), { recursive: true });
  const file = join(root, 'src', 'hello world.ts');
  await writeFile(file, 'export const message = "本地代码";\n');
  return { dir, root, file };
}

test('shared file requests are read-only and reject malformed parameters', () => {
  assert.equal(checkAgyCall({ kind: 'chat', writable: false }, 'file', { path: '/project/app.ts', view: 'file' }), false);
  for (const args of [{}, { path: '\0' }, { path: '/project/a', view: 'execute' }]) {
    assert.throws(() => checkAgyCall({ kind: 'chat' }, 'file', args), /无效/);
  }
  assert.throws(() => checkAgyCall({ kind: 'plugin' }, 'file', { path: '/project/a' }), /不支持/);
});

test('preview chunks preserve binary bytes, stay within frame limits and detect changed files', async t => {
  const { root } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  const { FILE_CHUNK_BYTES, MAX_PREVIEW_BYTES } = await import('../shared/file-types.ts');
  const { MAX_FRAME_BYTES } = await import('../shared/protocol.ts');
  const bytes = Buffer.alloc(FILE_CHUNK_BYTES * 2 + 7);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  await writeFile(join(root, 'image.png'), bytes);
  const parts = [];
  let offset = 0, version;
  do {
    const value = await readLocalFile([root], { path: 'image.png', view: 'preview', offset, version });
    assert.equal(value.offset, offset);
    assert.equal(value.size, bytes.length);
    assert.equal(value.mime, 'image/png');
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < MAX_FRAME_BYTES - 256);
    const chunk = Buffer.from(value.data, 'base64');
    parts.push(chunk);
    offset += chunk.length;
    version = value.version;
  } while (offset < bytes.length);
  assert.deepEqual(Buffer.concat(parts), bytes);
  await writeFile(join(root, 'image.png'), Buffer.alloc(bytes.length, 42));
  await assert.rejects(readLocalFile([root], { path: 'image.png', view: 'preview', offset: FILE_CHUNK_BYTES, version }), /变化/);
  await writeFile(join(root, 'large.pdf'), Buffer.alloc(MAX_PREVIEW_BYTES + 1));
  await assert.rejects(readLocalFile([root], { path: 'large.pdf', view: 'preview' }), /20 MiB/);
  await writeFile(join(root, 'empty.svg'), '');
  assert.equal((await readLocalFile([root], { path: 'empty.svg', view: 'preview' })).data, '');
});

test('preview requests enforce shared roots and validate chunk cursors', async t => {
  const { dir, root } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  await writeFile(join(dir, 'secret.png'), 'private');
  await symlink(join(dir, 'secret.png'), join(root, 'escape.png'));
  // A path starting with `/` is absolute on Windows too (`path.relative` says so);
  // it must never resolve inside a shared root.
  for (const path of ['../secret.png', 'escape.png', '/secret.png']) {
    await assert.rejects(readLocalFile([root], { path, view: 'preview' }), /共享/);
  }
  for (const args of [{ offset: -1 }, { offset: 0.5 }, { offset: 1 }, { offset: 0, version: 'invalid' }, { view: 'diff', offset: 0 }]) {
    assert.throws(() => checkAgyCall({ kind: 'chat' }, 'file', { path: 'a.png', view: 'preview', ...args }), /无效/);
  }
  await assert.rejects(readLocalFile([root], { path: 'src', view: 'preview' }), /预览|普通文件/);
});

test('on-demand file reads return fresh disk content and preserve link line numbers', async t => {
  const { root, file } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  const first = await readLocalFile([root], { path: pathToFileURL(file).href + '#L2-L4', view: 'file' });
  assert.equal(first.path, await realpath(file));
  assert.equal(first.content, 'export const message = "本地代码";\n');
  assert.equal(first.line, 2);
  assert.equal(first.endLine, 4);
  await writeFile(file, 'changed on disk\n');
  assert.equal((await readLocalFile([root], { path: 'src/hello world.ts:1' })).content, 'changed on disk\n');
  assert.equal((await readLocalFile([root], { path: first.path })).content, 'changed on disk\n');
});

test('diff reads include staged and unstaged changes, new files and deleted files', async t => {
  const { root, file } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  await git(root, 'init', '-q');
  await git(root, 'add', '.');
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
  await writeFile(file, 'staged\n');
  await git(root, 'add', '.');
  await writeFile(file, 'current\n');
  const changed = await readLocalFile([root], { path: file, view: 'diff' });
  assert.match(changed.diff, /-export const message/);
  assert.match(changed.diff, /\+current/);
  assert.equal(changed.content, 'current\n');
  await writeFile(join(root, '-new.ts'), 'new code\n');
  const added = await readLocalFile([root], { path: '-new.ts', view: 'diff' });
  assert.match(added.diff, /\+new code/);
  await rm(file);
  const deleted = await readLocalFile([root], { path: file, view: 'diff' });
  assert.equal(deleted.content, null);
  assert.match(deleted.diff, /-export const message/);
  const artifacts = join(root, 'artifacts');
  await mkdir(artifacts);
  const relativeDeleted = await readLocalFile([root, artifacts], { path: 'src/hello world.ts', view: 'diff' });
  assert.match(relativeDeleted.diff, /-export const message/);
});

test('short file references resolve uniquely and never guess between matching files', async t => {
  const { root } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  assert.match((await readLocalFile([root], { path: 'hello world.ts' })).content, /本地代码/);
  await mkdir(join(root, 'other'));
  await writeFile(join(root, 'other', 'hello world.ts'), 'another');
  await assert.rejects(readLocalFile([root], { path: 'hello world.ts' }), /多个|同名/);
});

test('absolute temporary paths allow nested files and previews without a project', { skip: !['win32', 'darwin'].includes(process.platform) }, async t => {
  const { root, file } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  const path = join(root, 'src', '报告.md');
  await writeFile(path, 'temporary report');
  assert.match((await readLocalFile([], { path: file })).content, /本地代码/);
  const chunk = await readLocalFile([], { path: pathToFileURL(path).href, view: 'preview' });
  assert.equal(Buffer.from(chunk.data, 'base64').toString(), 'temporary report');
  await assert.rejects(readLocalFile([], { path: '报告.md' }), /共享/);
  await assert.rejects(readLocalFile([], { path, view: 'diff' }), /共享/);
  await assert.rejects(readLocalFile([], { path: import.meta.filename }), /共享/);
});

test('file reads cannot escape shared roots through traversal or symlinks', async t => {
  const { dir, root } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  await writeFile(join(dir, 'private.txt'), 'private');
  await symlink(join(dir, 'private.txt'), join(root, 'link.txt'));
  for (const path of ['../private.txt', import.meta.filename, 'link.txt', 'https://example.com/a']) {
    await assert.rejects(readLocalFile([root], { path }), /共享|路径/);
  }
  await assert.rejects(readLocalFile([root], { path: 'missing.ts' }), /不存在/);
  await assert.rejects(readLocalFile([root], { path: 'src' }), /普通文件/);
});

test('unsupported content and ambiguous multi-root paths fail without returning partial source', async t => {
  const { dir, root } = await fixture(t);
  const { readLocalFile, MAX_FILE_BYTES } = await import('../client/files/read.ts');
  await writeFile(join(root, 'binary'), Buffer.from([0, 1, 2]));
  await writeFile(join(root, 'encoding'), Buffer.from([0xff, 0xfe]));
  await writeFile(join(root, 'large'), Buffer.alloc(MAX_FILE_BYTES + 1, 65));
  await assert.rejects(readLocalFile([root], { path: 'binary' }), /二进制/);
  await assert.rejects(readLocalFile([root], { path: 'encoding' }), /UTF-8/);
  await assert.rejects(readLocalFile([root], { path: 'large' }), /128 KiB/);
  const second = join(dir, 'second');
  await mkdir(second);
  await writeFile(join(root, 'same.ts'), 'one');
  await writeFile(join(second, 'same.ts'), 'two');
  await assert.rejects(readLocalFile([root, second], { path: 'same.ts' }), /同名/);
  await assert.rejects(readLocalFile([root], { path: 'same.ts', view: 'diff' }), /Git 仓库/);
});

test('diffs find nested repositories and compare unborn repositories against an empty file', async t => {
  const { root, file } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  await git(join(root, 'src'), 'init', '-q');
  const value = await readLocalFile([root], { path: file, view: 'diff' });
  assert.match(value.diff, /\+export const message/);
});

test('binary files keep Git diff summaries and their bytes are sent only by preview requests', async t => {
  const { root } = await fixture(t);
  const { readLocalFile } = await import('../client/files/read.ts');
  await git(root, 'init', '-q');
  await writeFile(join(root, 'image.png'), Buffer.from([0, 255, 1]));
  const added = await readLocalFile([root], { path: 'image.png', view: 'diff' });
  assert.match(added.diff, /Binary files/);
  assert.equal(added.content, null);
  assert.equal(added.data, undefined);
  await git(root, 'add', '.');
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline');
  await writeFile(join(root, 'image.png'), Buffer.from([0, 255, 2]));
  assert.match((await readLocalFile([root], { path: 'image.png', view: 'diff' })).diff, /Binary files/);
  await rm(join(root, 'image.png'));
  assert.match((await readLocalFile([root], { path: 'image.png', view: 'diff' })).diff, /Binary files/);
});

test('the host uploads source only for an explicit file request and rechecks sharing', async t => {
  const { dir, root, file } = await fixture(t);
  const config = join(dir, 'config');
  await mkdir(join(config, 'projects'), { recursive: true });
  const projectConfig = join(config, 'projects', 'test.json');
  await writeFile(projectConfig, JSON.stringify({ id: 'test', name: 'Test', projectResources: {
    resources: [{ folderUri: pathToFileURL(root).href }],
  } }));
  const previous = { config: process.env.AGY_CONFIG_DIR, data: process.env.AGY_DATA_DIR };
  process.env.AGY_CONFIG_DIR = config;
  process.env.AGY_DATA_DIR = join(dir, 'data');
  t.after(() => {
    for (const [key, value] of [['AGY_CONFIG_DIR', previous.config], ['AGY_DATA_DIR', previous.data]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const { AgyHost } = await import('../client/agy/host.ts');
  const sent = [];
  const host = new AgyHost({ projectIds: ['test'] }, msg => sent.push(msg), () => {});
  t.after(() => host.close());
  await host.refreshChats();
  assert.deepEqual(sent, []);
  const sessionId = [...host.chats.keys()][0];
  assert.doesNotMatch(JSON.stringify([...host.chats.values()]), /本地代码/);
  await host.handle({ sessionId, requestId: 'read', op: 'file', args: { path: file } });
  assert.equal(sent.at(-1).error, undefined);
  assert.match(sent.at(-1).value.content, /本地代码/);
  await writeFile(join(root, 'image.png'), Buffer.from([0, 255, 1]));
  await host.handle({ sessionId, requestId: 'preview', op: 'file', args: { path: 'image.png', view: 'preview' } });
  assert.equal(sent.at(-1).value.data, 'AP8B');
  const version = sent.at(-1).value.version;
  await rm(projectConfig);
  await host.handle({ sessionId, requestId: 'preview-revoked', op: 'file', args: { path: 'image.png', view: 'preview', offset: 1, version } });
  assert.match(sent.at(-1).error, /共享项目已关闭/);
  await host.handle({ sessionId, requestId: 'revoked', op: 'file', args: { path: file } });
  assert.match(sent.at(-1).error, /共享项目已关闭/);
  assert.equal(sent.at(-1).value, undefined);
});
