import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileReference, readLocalFile, shortPathMatch, within } from '../client/files/read.ts';
import { sameCodexPath } from '../client/codex/paths.ts';
import { diskName, UploadStore } from '../client/files/upload.ts';
import { samePath } from '../client/storage/jsonl.ts';
import { antigravityUserData } from '../client/agy/usage.ts';
import { replaceFile } from '../client/agy/sidecar-config.ts';
import { candidates, pipeName, privateDirectory, publishedPipe, publishPipe } from '../client/agy/sidecar/ipc.ts';
import { displayCall } from '../client/agy/transcript.ts';
import { trajectoryActivity } from '../client/agy/trajectory.ts';

const temporary = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'remote-win-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('Windows file references accept drive letters but still reject URL schemes', () => {
  assert.deepEqual(fileReference('C:\\work\\app\\src\\main.ts:12', 'win32'), { path: 'C:\\work\\app\\src\\main.ts', line: 12, endLine: 12 });
  assert.deepEqual(fileReference('d:/work/app.ts#L3-L5', 'win32'), { path: 'd:/work/app.ts', line: 3, endLine: 5 });
  assert.equal(fileReference('file:///C:/work/My%20App/a.ts', 'win32').path, 'C:\\work\\My App\\a.ts');
  assert.deepEqual(fileReference('/E:/前端/说明.md#L2-L4', 'win32'), { path: 'E:/前端/说明.md', line: 2, endLine: 4 });
  assert.equal(fileReference('/E:/前端/说明.md', 'darwin').path, '/E:/前端/说明.md');
  for (const value of ['https://example.com/a.ts', 'vscode:extension', 'C:relative.ts']) assert.throws(() => fileReference(value, 'win32'), /文件路径无效/);
  // A drive letter stays a URL scheme on macOS, as before.
  assert.throws(() => fileReference('C:\\work\\a.ts', 'darwin'), /文件路径无效/);
  assert.equal(fileReference('~\\notes.md', 'darwin').path, '~\\notes.md');
});

test('Windows Markdown drive links open shared files and distinguish missing files from unshared paths', { skip: process.platform !== 'win32' }, async t => {
  const dir = await temporary(t);
  const root = join(dir, '前端');
  await mkdir(root);
  const file = join(root, '绑定流程.md');
  await writeFile(file, '# 绑定流程');
  const path = '/' + file.replaceAll('\\', '/');
  const preview = await readLocalFile([root], { path, view: 'preview' });
  assert.equal(Buffer.from(preview.data, 'base64').toString(), '# 绑定流程');
  assert.equal((await readLocalFile([root], { path })).content, '# 绑定流程');
  await assert.rejects(readLocalFile([root], { path: path + '.missing' }), /^Error: 文件不存在$/);
  await assert.rejects(readLocalFile([root], { path: '/' + import.meta.filename.replaceAll('\\', '/') }), /^Error: 文件不在共享项目目录内$/);
});

test('Codex matches mixed drive separators without changing literal namespace paths', () => {
  assert.ok(sameCodexPath('C:/Work\\Repo', '\\\\?\\c:\\work\\repo', 'win32'));
  assert.ok(!sameCodexPath('C:/Work/Repo', '\\\\?\\C:\\Work/Repo', 'win32'));
  assert.ok(!sameCodexPath('C:/Work/Repo.', '\\\\?\\C:\\Work\\Repo.', 'win32'));
  assert.ok(!sameCodexPath('C:/Work/Repo', 'C:\\Work\\Repo', 'darwin'));
});

test('Windows file containment handles namespace spelling on either side of the boundary', () => {
  const root = 'C:\\Users\\Me\\Documents\\Codex', file = root + '\\outputs\\demo.html';
  assert.ok(within(root, '\\\\?\\' + file.toLowerCase(), 'win32'));
  assert.ok(within('\\\\?\\' + root, file.replaceAll('\\', '/'), 'win32'));
  for (const outside of [root + '-other\\demo.html', root + '\\..\\private.txt', 'D:\\demo.html', '\\\\server\\share\\demo.html']) {
    assert.ok(!within('\\\\?\\' + root, outside, 'win32'));
  }
});

test('short paths match either separator and any case on Windows only', () => {
  assert.ok(shortPathMatch('C:\\repo\\src\\App.tsx', 'src/app.tsx', 'win32'));
  assert.ok(shortPathMatch('C:\\repo\\src\\App.tsx', 'src\\App.tsx', 'win32'));
  assert.ok(!shortPathMatch('C:\\repo\\xsrc\\App.tsx', 'src/App.tsx', 'win32'));
  assert.ok(shortPathMatch('/repo/src/App.tsx', 'src/App.tsx', 'darwin'));
  assert.ok(!shortPathMatch('/repo/src/App.tsx', 'src/app.tsx', 'darwin'));
});

test('history paths compare without case on Windows only', () => {
  assert.ok(samePath('C:\\Users\\Me\\.codex\\a.jsonl', 'c:\\users\\me\\.codex\\A.jsonl', 'win32'));
  assert.ok(!samePath('/Users/me/a.jsonl', '/users/me/a.jsonl', 'darwin'));
});

test('attachment names become valid Windows file names without changing other systems', () => {
  assert.equal(diskName('a:b?.png', 'win32'), 'a_b_.png');
  assert.equal(diskName('report. ', 'win32'), 'report');
  assert.equal(diskName('CON.txt', 'win32'), '_CON.txt');
  assert.equal(diskName('console.log', 'win32'), 'console.log');
  assert.equal(diskName('...', 'win32'), 'attachment');
  const long = diskName('x'.repeat(200) + '.png', 'win32');
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.png'));
  assert.equal(diskName('a:b?.png', 'darwin'), 'a:b?.png');
});

test('the upload directory skips POSIX owner checks on Windows and stores the safe name', async t => {
  const root = join(await temporary(t), 'uploads');
  await mkdir(root, { mode: 0o755 });
  await chmod(root, 0o755);
  const chunk = { uploadId: '11111111-2222-4333-8444-555555555555', name: 'plan:v2.txt', mime: 'text/plain', size: 2, offset: 0, data: Buffer.from('hi').toString('base64') };
  await assert.rejects(new UploadStore(root, 'darwin').chunk(chunk), /仅当前用户可访问/);
  const store = new UploadStore(root, 'win32');
  assert.equal((await store.chunk(chunk)).complete, true);
  const [file] = store.resolve([{ uploadId: chunk.uploadId }]);
  assert.equal(file.name, 'plan:v2.txt');
  assert.equal(file.path, join(root, chunk.uploadId, 'plan_v2.txt'));
  assert.equal(await readFile(file.path, 'utf8'), 'hi');
});

test('Antigravity user data follows each platform convention', () => {
  assert.equal(antigravityUserData('darwin', {}, '/Users/me'), '/Users/me/Library/Application Support/Antigravity');
  assert.equal(antigravityUserData('win32', { APPDATA: '/roaming' }, '/home'), join('/roaming', 'Antigravity'));
  assert.equal(antigravityUserData('linux', {}, '/home/me'), '/home/me/.config/Antigravity');
  assert.equal(antigravityUserData('win32', { AGY_USER_DATA_DIR: '/custom' }, '/home'), '/custom');
});

test('config replacement retries a file Windows still holds open', async () => {
  let calls = 0;
  const busy = async () => { if (++calls < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' }); };
  await replaceFile('a', 'b', 'win32', busy);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(replaceFile('a', 'b', 'darwin', busy), /busy/);
  assert.equal(calls, 1);
});

test('the sidecar publishes a named pipe on Windows and the Client reads only valid ones', async t => {
  const dir = await temporary(t);
  await chmod(dir, 0o755);
  await assert.rejects(privateDirectory(false, dir, 'darwin'), /仅当前用户可访问/);
  await privateDirectory(false, dir, 'win32');
  const pipe = pipeName();
  assert.match(pipe, /^\\\\\.\\pipe\\remote-ssh-agy-[0-9a-f-]{36}$/);
  // An exited sidecar's file is removed; a file of a running process stays.
  await writeFile(join(dir, '999999999.pipe'), JSON.stringify({ path: pipeName() }));
  await writeFile(join(dir, process.ppid + '.pipe'), JSON.stringify({ path: pipeName() }));
  await writeFile(join(dir, '42.pipe'), JSON.stringify({ path: '\\\\.\\pipe\\other-app' }));
  await writeFile(join(dir, '43.pipe'), 'not json');
  await assert.rejects(publishPipe('\\\\.\\pipe\\other-app', dir, 7), /管道名称无效/);
  const file = await publishPipe(pipe, dir, 7);
  assert.equal(await publishedPipe(file), pipe);
  const names = await readdir(dir);
  assert.ok(!names.includes('999999999.pipe'));
  assert.ok(names.includes(process.ppid + '.pipe'));
  assert.ok(!names.some(name => name.endsWith('.tmp')));
  const found = await candidates(dir, 'win32');
  assert.equal(found.length, 2);
  assert.ok(found.includes(pipe));
  assert.deepEqual(await candidates(dir, 'darwin'), []);
});

test('tool titles take the file name from Windows paths and file URLs', () => {
  assert.equal(displayCall({ name: 'view_file' }, { Path: 'C:\\repo\\src\\index.ts' }).title, 'index.ts');
  const step = { status: 'CORTEX_STEP_STATUS_DONE', metadata: { toolCall: { name: 'view_file' } },
    generic: { result: { stepRenderInfo: { titleParts: [{ text: '已查看' }, { file: { uri: 'file:///tmp/My%20Notes.md' } }] } } } };
  assert.equal(trajectoryActivity(step, 1).row.call.title, '已查看 My Notes.md');
});
