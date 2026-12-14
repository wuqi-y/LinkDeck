import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, appendFile, rm, symlink, rename, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, toNamespacedPath } from 'node:path';
import { codexProjects, codexThreads, codexHistory, codexProjectId, codexRolloutActive, codexRolloutUserInputs, CODEX_ROLLOUT_STALE_MS } from '../client/codex/store.ts';
import { codexRow } from '../client/codex/transcript.ts';
import { publicItem } from '../client/codex/control.ts';
import { CodexInlineImages } from '../client/codex/inline-images.ts';
import { FILE_CHUNK_BYTES } from '../shared/file-types.ts';
import { CodexHost } from '../client/codex/host.ts';
import { CODEX_PROJECTLESS } from '../shared/codex.ts';
const a = '12345678-1234-1234-1234-123456789abc', b = '22345678-1234-1234-1234-123456789abc';
const event = item => ({ type: 'event_msg', timestamp: '2026-12-03T10:00:00Z', payload: { type: 'item_completed', item } });
const user = text => event({ type: 'UserMessage', content: [{ type: 'text', text }] });
const assistant = text => event({ type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' });
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'codex-adapter-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, "project ' one"), other = join(home, 'private');
  await mkdir(root); await mkdir(other); await mkdir(join(home, 'sessions'));
  const path = id => join(home, 'sessions', `rollout-${id}.jsonl`);
  const meta = (id, cwd) => ({ type: 'session_meta', payload: { id, cwd, base_instructions: 'PRIVATE INSTRUCTIONS' } });
  await writeFile(path(a), [meta(a, root), user('你好'), assistant('完成')].map(JSON.stringify).join('\n') + '\n');
  await writeFile(path(b), [meta(b, other), user('private chat')].map(JSON.stringify).join('\n') + '\n');
  const db = new DatabaseSync(join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, rollout_path TEXT, updated_at INTEGER, archived INTEGER, history_mode TEXT)');
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(a, 'Shared chat', root, path(a), 100, 0, 'paginated');
  insert.run(b, 'Private chat', other, path(b), 101, 0, 'paginated');
  db.exec(`ALTER TABLE threads ADD COLUMN source TEXT DEFAULT 'vscode';
    ALTER TABLE threads ADD COLUMN originator TEXT DEFAULT 'Codex Desktop';
    ALTER TABLE threads ADD COLUMN project_id TEXT;
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, position INTEGER);
    CREATE TABLE project_roots (project_id TEXT, path TEXT, position INTEGER);`);
  db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run('app-one', 'App project', 0);
  db.prepare('INSERT INTO projects VALUES (?, ?, ?)').run('app-two', 'Other app project', 1);
  db.prepare('INSERT INTO project_roots VALUES (?, ?, ?)').run('app-one', root, 0);
  db.prepare('INSERT INTO project_roots VALUES (?, ?, ?)').run('app-two', other, 0);
  db.close();
  const change = (sql, ...values) => { const db = new DatabaseSync(join(home, 'state_5.sqlite')); try { db.prepare(sql).run(...values); } finally { db.close(); } };
  return { home, root, other, path, change, id: codexProjectId(root) };
}

async function appCatalog(f) {
  await mkdir(join(f.home, 'sqlite'));
  const file = join(f.home, 'sqlite', 'codex.db'), db = new DatabaseSync(file);
  db.exec(`CREATE TABLE local_thread_catalog (host_id TEXT, thread_id TEXT, cwd TEXT,
    source_kind TEXT, thread_source TEXT, project_id TEXT, missing_candidate INTEGER,
    PRIMARY KEY (host_id, thread_id));`);
  db.prepare('INSERT INTO local_thread_catalog VALUES (?, ?, ?, ?, ?, ?, ?)').run('local', a, f.root, 'vscode', 'user', null, 0);
  db.close();
  return { file, change(sql, ...values) {
    const db = new DatabaseSync(file);
    try { db.prepare(sql).run(...values); } finally { db.close(); }
  } };
}

test('an unsupported desktop handshake keeps shared history readable and only transient failures retry', async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const [error, health, attempts] of [
    ['Error invoking remote method: "mcp-request" is not implemented in Electron.', 'incompatible', 1],
    ['App 调试端口未监听', 'recovering', 2],
  ]) {
    let calls = 0;
    const events = [], statuses = [];
    const host = new CodexHost([f.id], e => events.push(e), (...args) => statuses.push(args), f.home,
      { codexWriteEnabled: true }, () => ({
        async connect() { calls++; throw new Error(error); },
        close() {},
      }));
    t.after(() => host.close());
    await host.start();
    now += 60_000;
    await host.poll();
    assert.equal(calls, attempts);
    assert.equal(statuses.at(-1)[2], health);
    assert.deepEqual(events.at(-1).items.find(item => item.id === a).operations, ['history', 'file']);
    host.close();
  }
});

test('App catalog preserves visible shared-daemon user chats across adapter reconnects', async t => {
  const f = await fixture(t), catalog = await appCatalog(f);
  f.change('UPDATE threads SET originator = ? WHERE id = ?', 'shared-daemon-client', a);
  const before = await readFile(catalog.file);
  for (let reconnect = 0; reconnect < 2; reconnect++) {
    assert.deepEqual((await codexThreads(f.home, [f.id])).map(row => row.id), [a]);
  }
  assert.deepEqual(await readFile(catalog.file), before);
});

test('App catalog membership excludes other hosts, non-user sources and missing entries', async t => {
  const f = await fixture(t), catalog = await appCatalog(f);
  f.change('UPDATE threads SET originator = ? WHERE id = ?', 'shared-client', a);
  for (const [field, values, original] of [
    ['host_id', ['ssh:other', 'remote-control:other', 'chatgpt'], 'local'],
    ['source_kind', ['cli', 'exec', 'subAgent'], 'vscode'],
    ['thread_source', [null, 'automation', 'internal'], 'user'],
    ['missing_candidate', [1], 0],
  ]) {
    for (const value of values) {
      catalog.change(`UPDATE local_thread_catalog SET ${field} = ?`, value);
      assert.deepEqual(await codexThreads(f.home, [f.id]), [], `${field}=${value}`);
    }
    catalog.change(`UPDATE local_thread_catalog SET ${field} = ?`, original);
  }
  for (const source of ['cli', 'exec', '{"subagent":{}}']) {
    f.change('UPDATE threads SET source = ? WHERE id = ?', source, a);
    assert.deepEqual(await codexThreads(f.home, [f.id]), [], source);
  }
  f.change('UPDATE threads SET source = ? WHERE id = ?', 'vscode', a);
  catalog.change('UPDATE local_thread_catalog SET thread_source = ?', 'voice_chat');
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(row => row.id), [a]);
  catalog.change('DELETE FROM local_thread_catalog');
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('App catalog cannot override project exclusions or a mismatched directory', async t => {
  const f = await fixture(t), catalog = await appCatalog(f);
  f.change('UPDATE threads SET originator = ? WHERE id = ?', 'shared-client', a);
  catalog.change('UPDATE local_thread_catalog SET cwd = ?', f.other);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  catalog.change('UPDATE local_thread_catalog SET cwd = ?, project_id = ?', f.root, 'app-two');
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-one', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  catalog.change('UPDATE local_thread_catalog SET project_id = NULL');
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-two', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  f.change('UPDATE threads SET project_id = NULL WHERE id = ?', a);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ 'projectless-thread-ids': [a] }));
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({
    'thread-project-assignments': { [a]: { projectKind: 'local', projectId: 'app-two' } },
  }));
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('App catalog supports absent older catalogs but rejects unknown schema and symlinks', async t => {
  const f = await fixture(t), catalog = await appCatalog(f);
  catalog.change('DROP TABLE local_thread_catalog');
  await assert.rejects(codexThreads(f.home, [f.id]), /App 会话目录格式不受支持/);
  await rm(catalog.file);
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(row => row.id), [a]);
  await symlink(join(f.home, 'state_5.sqlite'), catalog.file);
  await assert.rejects(codexThreads(f.home, [f.id]), /符号链接/);
  await rm(catalog.file);
  await rename(join(f.home, 'sqlite'), join(f.home, 'sqlite-moved'));
  await symlink(join(f.home, 'sqlite-moved'), join(f.home, 'sqlite'));
  await assert.rejects(codexThreads(f.home, [f.id]), /符号链接/);
});

test('App catalog reads current WAL changes without writing the database', async t => {
  const f = await fixture(t), catalog = await appCatalog(f);
  f.change('UPDATE threads SET originator = ? WHERE id = ?', 'shared-client', a);
  const db = new DatabaseSync(catalog.file);
  t.after(() => db.close());
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  db.prepare('UPDATE local_thread_catalog SET missing_candidate = 1').run();
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  db.prepare('UPDATE local_thread_catalog SET missing_candidate = 0').run();
  const before = await readFile(catalog.file + '-wal');
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(row => row.id), [a]);
  assert.deepEqual(await readFile(catalog.file + '-wal'), before);
});

test('Codex discovers App projects and scopes SQL parameters exactly', async t => {
  const f = await fixture(t), before = await readFile(join(f.home, 'state_5.sqlite'));
  assert.equal((await codexProjects(f.home)).length, 2);
  assert.deepEqual(await codexThreads(f.home, []), []);
  const rows = await codexThreads(f.home, [f.id]);
  assert.deepEqual(rows.map(row => row.id), [a]);
  assert.deepEqual(await readFile(join(f.home, 'state_5.sqlite')), before);
  f.change('UPDATE threads SET archived = 1 WHERE id = ?', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('recent chats open without sharing any project, including legacy IDs and Windows namespaced paths', async t => {
  const f = await fixture(t), catalog = await appCatalog(f), events = [];
  f.change('DELETE FROM project_roots');
  f.change('ALTER TABLE threads ADD COLUMN thread_source TEXT');
  f.change('UPDATE threads SET thread_source = ?, cwd = ? WHERE id = ?', 'user', toNamespacedPath(f.root), a);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ 'projectless-thread-ids': [b] }));
  const outputRoot = join(f.home, 'Documents', 'Codex');
  const output = join(outputRoot, '2026-12-10', 'hua-y', 'outputs');
  await mkdir(output, { recursive: true });
  const html = join(output, 'pelican-ride.html');
  await writeFile(html, '<p>output</p>');
  const host = new CodexHost([CODEX_PROJECTLESS.id], event => events.push(event), () => {}, f.home, { codexWriteEnabled: false, codexOutputRoot: outputRoot });
  t.after(() => host.close());
  await host.start();
  assert.deepEqual(events[0].items.map(item => [item.id, item.projectId, item.operations]), [
    [b, CODEX_PROJECTLESS.id, ['history', 'file']], [a, CODEX_PROJECTLESS.id, ['history', 'file']],
  ]);
  const call = (op, args = {}) => host.handle({ requestId: op, sessionId: a, op, args });
  await call('history');
  assert.deepEqual(events.at(-1).value?.messages.map(row => row.text), ['你好', '完成'], events.at(-1).error);
  await call('file', { path: html, view: 'preview' });
  assert.equal(Buffer.from(events.at(-1).value.data, 'base64').toString(), '<p>output</p>');
  await call('file', { path: html });
  assert.equal(events.at(-1).value.content, '<p>output</p>');
  await call('file', { path: import.meta.filename });
  assert.ok(events.at(-1).error);
  await call('file', { path: 'private.txt' });
  assert.ok(events.at(-1).error);
  catalog.change('UPDATE local_thread_catalog SET missing_candidate = 1');
  await call('file', { path: html, view: 'preview' });
  assert.match(events.at(-1).error, /移出共享范围/);
  await call('history');
  assert.match(events.at(-1).error, /移出共享项目/);
  catalog.change('UPDATE local_thread_catalog SET missing_candidate = 0');
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-one', a);
  await call('history');
  assert.match(events.at(-1).error, /移出共享项目/);
});

test('a user chat under a saved root belongs to that project unless explicitly marked projectless', async t => {
  const f = await fixture(t);
  await appCatalog(f);
  f.change('ALTER TABLE threads ADD COLUMN thread_source TEXT');
  f.change('UPDATE threads SET thread_source = ?, originator = ? WHERE id = ?', 'user', 'codex-tui', a);
  assert.deepEqual(await codexThreads(f.home, [CODEX_PROJECTLESS.id]), []);
  const rows = await codexThreads(f.home, [f.id, CODEX_PROJECTLESS.id]);
  assert.deepEqual(rows.map(t => [t.id, t.projectId]), [[a, f.id]]);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ 'projectless-thread-ids': [a] }));
  assert.deepEqual((await codexThreads(f.home, [f.id, CODEX_PROJECTLESS.id])).map(t => [t.id, t.projectId]), [[a, CODEX_PROJECTLESS.id]]);
});

test('Windows Codex host lists and reads sessions whose indexes use different spellings of the shared path', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t), catalog = await appCatalog(f), events = [];
  f.change('UPDATE threads SET cwd = ?, rollout_path = ?, originator = NULL WHERE id = ?',
    toNamespacedPath(f.root.toLowerCase()), toNamespacedPath(f.path(a)), a);
  const host = new CodexHost([f.id], event => events.push(event), () => {}, f.home);
  t.after(() => host.close());
  await host.start();
  assert.deepEqual(events[0].items.map(item => [item.id, item.projectId]), [[a, f.id]]);

  const history = () => host.handle({ requestId: 'history', sessionId: a, op: 'history', args: {} });
  await history();
  assert.deepEqual(events.at(-1).value?.messages.map(row => row.text), ['你好', '完成'], events.at(-1).error);

  catalog.change('UPDATE local_thread_catalog SET project_id = ?', 'app-two');
  await history();
  assert.match(events.at(-1).error, /移出共享项目/);
});

test('Windows Codex matches legacy project assignments to their shared root', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t);
  f.change('UPDATE threads SET cwd = ?, originator = NULL WHERE id = ?', toNamespacedPath(f.root), a);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({
    'thread-project-assignments': { [a]: { projectKind: 'local', projectId: 'legacy-one' } },
    'local-projects': { 'legacy-one': { rootPaths: [f.root.toLowerCase()] } },
  }));
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(thread => thread.id), [a]);

  f.change('UPDATE project_roots SET path = ? WHERE project_id = ?', f.root.toLowerCase(), 'app-two');
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('history exports visible messages, preserves UTF-8 byte cursors and excludes internal records', async t => {
  const f = await fixture(t), [thread] = await codexThreads(f.home, [f.id]);
  const page = await codexHistory(f.home, thread, {});
  assert.deepEqual(page.messages.map(row => row.text), ['你好', '完成']);
  assert.deepEqual(await codexHistory(f.home, thread, { version: page.version }), { unchanged: true, version: page.version });
  await appendFile(f.path(a), JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'system', content: 'SECRET' } }) + '\n');
  await appendFile(f.path(a), Array.from({ length: 600 }, (_, i) => JSON.stringify(user('中文-' + i + '-'.repeat(200)))).join('\n') + '\n');
  const latest = await codexHistory(f.home, thread, {});
  assert.ok(latest.before > 0);
  const previous = await codexHistory(f.home, thread, { before: latest.before });
  assert.equal(previous.end, latest.before);
  assert.ok(previous.messages.at(-1).offset < latest.messages[0].offset);
  assert.doesNotMatch(JSON.stringify(latest), /SECRET|PRIVATE INSTRUCTIONS/);
  await appendFile(f.path(a), '{"unfinished":');
  const partial = await codexHistory(f.home, thread, {});
  assert.equal(partial.end, latest.end);
});

test('desktop clipboard references stay scoped while local temporary paths follow the platform read policy', async t => {
  const f = await fixture(t), events = [];
  const screenshot = join(await realpath(tmpdir()), `codex-clipboard-${randomUUID()}.png`);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII=', 'base64');
  await writeFile(screenshot, png, { flag: 'wx' });
  t.after(() => rm(screenshot));
  await appendFile(f.path(a), JSON.stringify(event({ type: 'UserMessage', content: [{ type: 'local_image', path: screenshot }] })) + '\n');
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', f.root, b);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ 'projectless-thread-ids': [a] }));
  const host = new CodexHost([f.id, CODEX_PROJECTLESS.id], event => events.push(event), () => {}, f.home);
  t.after(() => host.close());
  await host.start();
  const call = async (sessionId, op, args) => {
    await host.handle({ requestId: 'attachment', sessionId, op, args });
    return events.at(-1);
  };
  const history = await call(a, 'history', {});
  const [image] = history.value.messages.at(-1).images ?? [];
  assert.match(image?.path ?? '', /^codex-image:/);
  const preview = await call(a, 'file', { path: image.path, view: 'preview' });
  assert.equal(preview.value.mime, 'image/png');
  assert.deepEqual(Buffer.from(preview.value.data, 'base64'), png);
  const direct = await call(a, 'file', { path: screenshot, view: 'preview' });
  if (['win32', 'darwin'].includes(process.platform)) assert.deepEqual(Buffer.from(direct.value.data, 'base64'), png);
  else assert.ok(direct.error);
  assert.ok((await call(b, 'file', { path: image.path, view: 'preview' })).error);
  assert.ok((await call(a, 'file', { path: image.path, view: 'file' })).error);
});

test('Codex inline history images survive client restarts and only allow scoped, versioned previews', async t => {
  const f = await fixture(t), events = [];
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4 * FILE_CHUNK_BYTES, 42)]);
  const image = { type: 'image', image_url: 'data:image/png;base64,' + bytes.toString('base64') };
  await appendFile(f.path(a), JSON.stringify(event({ type: 'UserMessage', content: [image] })) + '\n');
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', f.root, b);
  const createHost = () => new CodexHost([f.id], e => events.push(e), () => {}, f.home);
  let host = createHost();
  t.after(() => host.close());
  await host.start();
  const call = async (sessionId, op, args) => {
    await host.handle({ requestId: 'inline', sessionId, op, args });
    return events.at(-1);
  };
  const page = (await call(a, 'history', {})).value;
  assert.ok(JSON.stringify(page).length < 2048);
  const row = page.messages.at(-1);
  assert.equal(row.text, '');
  const path = row.images[0].path;
  assert.match(path, /^codex-image:inline\/\d+\/[a-f0-9]{64}\/image\.png$/);
  host.close();
  await appendFile(f.path(a), JSON.stringify(assistant('done')) + '\n');
  host = createHost();
  await host.start();
  const args = { path, view: 'preview' };
  const first = (await call(a, 'file', args)).value;
  assert.equal(first.size, bytes.length);
  assert.deepEqual(Buffer.from(first.data, 'base64'), bytes.subarray(0, FILE_CHUNK_BYTES));
  const tail = (await call(a, 'file', { ...args, offset: 4 * FILE_CHUNK_BYTES, version: first.version })).value;
  assert.deepEqual(Buffer.from(tail.data, 'base64'), bytes.subarray(4 * FILE_CHUNK_BYTES));
  assert.ok((await call(a, 'file', { ...args, version: '0'.repeat(64) })).error);
  assert.ok((await call(a, 'file', { ...args, view: 'file' })).error);
  assert.ok((await call(b, 'file', args)).error);
});

test('Codex inline live and legacy images preserve bytes and reject remote or mislabeled input', async () => {
  const url = 'data:image/png;base64,iVBORw0KGgo=';
  const live = publicItem({ id: 'u', type: 'userMessage', content: [{ type: 'image', url }, { type: 'text', text: '看图' }] }, 'turn');
  const legacy = codexRow({ type: 'event_msg', payload: { type: 'user_message', message: '', images: [url] } }, 0, 'legacy', undefined, 100);
  const cache = new CodexInlineImages();
  cache.remember(a, [live, legacy]);
  assert.equal(live.text, '看图');
  for (const row of [live, legacy]) {
    const args = { path: row.images[0].path, view: 'preview' };
    assert.equal((await cache.preview(a, args)).data, 'iVBORw0KGgo=');
    await assert.rejects(cache.preview(b, args));
  }
  for (let i = 0; i < 512; i++) {
    const data = Buffer.from('89504e470d0a1a0a' + i.toString(16).padStart(4, '0'), 'hex');
    cache.remember(a, [publicItem({ id: 'u' + i, type: 'userMessage', content: [{ type: 'image', url: 'data:image/png;base64,' + data.toString('base64') }] }, 'turn')]);
  }
  let source;
  const restored = await cache.preview(a, { path: live.images[0].path, view: 'preview' }, {
    live: async value => { source = value; return live; },
  });
  assert.deepEqual(source, { turnId: 'turn', itemId: 'u' });
  assert.equal(restored.data, 'iVBORw0KGgo=');
  for (const image_url of ['https://example.org/photo.png', url.replace('png', 'jpeg'), url + '!']) {
    assert.deepEqual(codexRow(event({ type: 'UserMessage', content: [{ type: 'image', image_url }] }), 0).images, [{}]);
  }
});

test('Codex never exposes model reasoning, injected messages, credential metadata or duplicate event formats', () => {
  for (const value of [
    { type: 'session_meta', payload: { token: 'secret' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'injected prompt' }] } },
    event({ type: 'Reasoning', raw_content: 'secret' }),
    event({ type: 'AgentMessage', phase: 'analysis', content: [{ type: 'Text', text: 'reasoning' }] }),
  ]) assert.equal(codexRow(value, 0), null);
  const legacy = { type: 'event_msg', payload: { type: 'user_message', message: 'legacy' } };
  assert.equal(codexRow(legacy, 0), null);
  assert.equal(codexRow(legacy, 0, 'legacy').text, 'legacy');
  assert.equal(codexRow(user('duplicate'), 0, 'legacy'), null);
});

test('memory citations survive saved history while assistant text retains its length limit', () => {
  const citation = '<oai-mem-citation>\n<citation_entries>\nMEMORY.md:2-4|note=[引用说明]\n</citation_entries>\n</oai-mem-citation>';
  const expected = { entries: [{ path: 'MEMORY.md', lineStart: 2, lineEnd: 4, note: '引用说明' }], threadIds: [] };
  const saved = codexRow(assistant('完成\n' + citation), 42);
  assert.equal(saved.text, '完成');
  assert.equal(saved.phase, 'final_answer');
  assert.deepEqual(saved.memoryCitation, expected);
  const legacy = codexRow({ type: 'event_msg', payload: { type: 'agent_message', message: '完成\n' + citation } }, 0, 'legacy');
  assert.deepEqual(legacy.memoryCitation, expected);
  assert.equal(legacy.text, '完成');
  const long = event({ type: 'AgentMessage', content: [{ type: 'Text', text: 'x'.repeat(70_000) }], memory_citation: expected });
  const bounded = codexRow(long, 0);
  assert.match(bounded.text, /^x{64000}\n\[内容过长/);
  assert.deepEqual(bounded.memoryCitation, expected);
});

test('compressed rollouts keep the same pages and validate the session header', { skip: !zlib.zstdCompressSync }, async t => {
  const f = await fixture(t), [thread] = await codexThreads(f.home, [f.id]);
  const file = f.path(a);
  await appendFile(file, Array.from({ length: 120 }, () => JSON.stringify(user('x'.repeat(1100))) + '\n').join(''));
  const latest = await codexHistory(f.home, thread, {});
  assert.ok(latest.before > 0);
  const older = await codexHistory(f.home, thread, { before: latest.before });
  await writeFile(file + '.zst', zlib.zstdCompressSync(await readFile(file)));
  await rm(file);
  const compressed = await codexHistory(f.home, thread, {});
  assert.deepEqual(compressed.messages, latest.messages);
  assert.equal(compressed.before, latest.before);
  assert.deepEqual((await codexHistory(f.home, thread, { before: compressed.before })).messages, older.messages);
  await assert.rejects(codexHistory(f.home, { ...thread, cwd: f.other }, {}), /不匹配/);
});

test('history rejects symlinks, a forged project header and a mismatched rollout ID', async t => {
  const f = await fixture(t), [thread] = await codexThreads(f.home, [f.id]);
  await assert.rejects(codexHistory(f.home, { ...thread, rollout: f.path(b) }, {}), /ID 不匹配/);
  const original = await readFile(f.path(a), 'utf8');
  await writeFile(f.path(a), original.replace(f.root, f.other));
  await assert.rejects(codexHistory(f.home, thread, {}), /授权项目不匹配/);
  await rm(f.path(a)); await symlink(f.path(b), f.path(a));
  await assert.rejects(codexHistory(f.home, thread, {}), /符号链接|目录/);
});

test('Codex host rechecks project authorization, enforces read-only and scopes file access', async t => {
  const f = await fixture(t), events = [];
  await writeFile(join(f.root, 'hello.txt'), 'shared');
  const host = new CodexHost([f.id], event => events.push(event), () => {}, f.home);
  t.after(() => host.close()); await host.start();
  assert.deepEqual(events[0].items[0].operations, ['history', 'file']);
  assert.equal(events[0].items[0].writable, false);
  const call = (op, args = {}) => host.handle({ requestId: 'request', sessionId: a, op, args });
  await call('message', { text: 'execute' }); assert.match(events.at(-1).error, /无法投递/);
  await call('file', { path: 'hello.txt' }); assert.equal(events.at(-1).value.content, 'shared');
  await call('file', { path: import.meta.filename }); assert.ok(events.at(-1).error);
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', f.other, a);
  await call('history'); assert.match(events.at(-1).error, /移出共享项目/);
  host.close(); const count = events.length; await call('history'); assert.equal(events.length, count);
});

test('unknown database and history schema fail explicitly', async t => {
  const f = await fixture(t);
  f.change('UPDATE threads SET history_mode = ? WHERE id = ?', 'future-format', a);
  await assert.rejects(codexThreads(f.home, [f.id]), /历史格式不受支持/);
  await rename(join(f.home, 'state_5.sqlite'), join(f.home, 'state_6.sqlite'));
  await assert.rejects(codexProjects(f.home), /索引版本不受支持/);
});

test('writable host publishes project creation and loaded chats, scopes files, and revokes writes on transport loss', async t => {
  const f = await fixture(t), root = await realpath(f.root), sharedId = codexProjectId(root), events = [], calls = [];
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', root, a);
  await writeFile(join(root, 'new.txt'), 'project file');
  const createdId = '32345678-1234-1234-1234-123456789abc';
  const metadata = new Map([[a, { id: a, cwd: toNamespacedPath(root), name: 'Shared', status: { type: 'idle' }, canAcceptDirectInput: true }]]);
  let callbacks;
  const host = new CodexHost([sharedId], event => events.push(event), () => {}, f.home,
    { codexWriteEnabled: true }, events => {
      callbacks = events;
      return { connect: async () => ({ codexHome: f.home }), close: () => events.disconnected(new Error('closed')), respond() {}, reject() {},
        request: async (method, params) => {
          calls.push({ method, params });
          if (method === 'thread/loaded/list') return { data: [...metadata.keys()], nextCursor: null };
          if (method === 'thread/read' || method === 'thread/resume') return { thread: metadata.get(params.threadId) };
          if (method === 'thread/unsubscribe') return { status: 'unsubscribed' };
          if (method === 'thread/start') { const thread = { ...metadata.get(a), id: createdId }; metadata.set(createdId, thread); return { thread }; }
          if (method === 'thread/turns/list' || method === 'thread/items/list') return { data: [], nextCursor: null };
          if (method === 'turn/start') return { turn: { id: 'turn', status: 'inProgress' } };
          throw new Error('unexpected RPC ' + method);
        } };
    });
  t.after(() => host.close()); await host.start();
  const catalog = () => events.filter(e => e.type === 'agent-catalog').at(-1).items;
  assert.equal(catalog().find(i => i.id === sharedId).kind, 'project');
  assert.equal(catalog().find(i => i.id === a).writable, true);
  assert.equal(catalog().some(i => i.id === b), false);
  await host.handle({ requestId: 'create', sessionId: sharedId, op: 'create', args: { text: 'hello', cwd: f.other, sandbox: 'danger-full-access' } });
  assert.deepEqual(events.find(e => e.requestId === 'create').value, { sessionId: createdId, sent: true });
  assert.equal(catalog().find(i => i.id === createdId).writable, true);
  assert.equal(calls.find(c => c.method === 'thread/start').params.cwd, root);
  await host.handle({ requestId: 'file', sessionId: createdId, op: 'file', args: { path: 'new.txt' } });
  assert.equal(events.find(e => e.requestId === 'file').value.content, 'project file');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const previous = callbacks;
  callbacks.disconnected(new Error('network lost'));
  assert.ok(catalog().every(item => !item.writable));
  const count = calls.length;
  await host.handle({ requestId: 'stale', sessionId: a, op: 'message', args: { text: 'no' } });
  assert.match(events.find(e => e.requestId === 'stale').error, /无法投递/); assert.equal(calls.length, count);
  await host.poll();
  assert.equal(callbacks, previous);
  t.mock.timers.tick(4000);
  await host.poll();
  assert.notEqual(callbacks, previous);
  assert.equal(catalog().find(i => i.id === a).writable, true);
  assert.equal(catalog().find(i => i.id === createdId).writable, true);
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 1);
  previous.disconnected(new Error('stale callback'));
  assert.equal(catalog().find(i => i.id === a).writable, true);
  // The desktop can keep a thread loaded after the Web releases its subscription.
  await host.handle({ requestId: 'release', sessionId: a, op: 'release', args: {} });
  assert.equal(events.find(e => e.requestId === 'release').value.released, true);
  callbacks.disconnected(new Error('second loss'));
  t.mock.timers.tick(4000);
  await host.poll();
  assert.equal(catalog().find(i => i.id === a).writable, false);
  const current = callbacks;
  host.close();
  t.mock.timers.tick(60_000);
  await host.poll();
  assert.equal(callbacks, current);
});

test('project choices come only from App projects, including empty projects, with App names', async t => {
  const f = await fixture(t);
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', join(f.home, 'workspace'), b);
  f.change('INSERT INTO projects VALUES (?, ?, ?)', 'empty', 'Empty app project', -1);
  f.change('INSERT INTO project_roots VALUES (?, ?, ?)', 'empty', join(f.home, 'empty'), 0);
  const projects = await codexProjects(f.home);
  assert.deepEqual(projects.map(p => [p.name, p.root]), [
    ['Empty app project', join(f.home, 'empty')], ['App project', f.root], ['Other app project', f.other],
  ]);
  f.change('DELETE FROM projects WHERE id = ?', 'app-one');
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('shared App projects exclude CLI, extensions, subagents and explicitly projectless chats', async t => {
  const f = await fixture(t);
  for (const [source, originator] of [['cli', 'Codex Desktop'], ['vscode', 'AgentPilot sidecar'], ['vscode', 'codex-tui'], ['{"subagent":{}}', 'Codex Desktop'], ['vscode', null]]) {
    f.change('UPDATE threads SET source = ?, originator = ? WHERE id = ?', source, originator, a);
    assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  }
  f.change('UPDATE threads SET source = ?, originator = ? WHERE id = ?', 'vscode', 'Codex Desktop', a);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ 'projectless-thread-ids': [a] }));
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({
    'thread-project-assignments': { [a]: { projectKind: 'local', projectId: 'legacy-one' } },
    'local-projects': { 'legacy-one': { rootPaths: [f.root] } },
  }));
  f.change('UPDATE threads SET originator = NULL WHERE id = ?', a);
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(t => t.id), [a]);
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-two', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('remote-created chats persist only with explicit membership of the same App project', async t => {
  const f = await fixture(t);
  f.change('UPDATE threads SET originator = ?, project_id = ? WHERE id = ?', 'remote_ssh', 'app-one', a);
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(t => t.id), [a]);
  f.change('UPDATE threads SET project_id = NULL WHERE id = ?', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-two', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
  f.change('UPDATE threads SET project_id = ?, source = ? WHERE id = ?', 'app-one', 'cli', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('durable App project membership survives the shared daemon originator changing', async t => {
  const f = await fixture(t);
  f.change('UPDATE threads SET originator = ?, project_id = ? WHERE id = ?', 'another-shared-client', 'app-one', a);
  assert.deepEqual((await codexThreads(f.home, [f.id])).map(row => row.id), [a]);
  f.change('UPDATE threads SET project_id = NULL WHERE id = ?', a);
  assert.deepEqual(await codexThreads(f.home, [f.id]), []);
});

test('host advertises takeover without loading history, then transitions to writable and back', async t => {
  const f = await fixture(t), events = [], calls = [], loaded = new Set();
  const thread = { id: a, cwd: f.root, projectId: 'app-one', name: 'Saved', status: { type: 'idle' }, canAcceptDirectInput: true };
  const host = new CodexHost([f.id], e => events.push(e), () => {}, f.home, { codexWriteEnabled: true }, () => ({
    connect: async () => ({ codexHome: f.home }), close() {}, respond() {}, reject() {},
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'thread/loaded/list') return { data: [...loaded], nextCursor: null };
      if (method === 'thread/resume') { loaded.add(params.threadId); return { thread }; }
      if (method === 'thread/read') return { thread };
      if (method === 'thread/turns/list') return { data: [], nextCursor: null };
      if (method === 'thread/unsubscribe') { loaded.delete(params.threadId); return { status: 'unsubscribed' }; }
      throw new Error('unexpected ' + method);
    },
  }));
  t.after(() => host.close()); await host.start();
  const catalog = () => events.filter(e => e.type === 'agent-catalog').at(-1).items.find(i => i.id === a);
  const call = op => host.handle({ requestId: op, sessionId: a, op, args: {} });
  assert.equal(catalog().writable, false); assert.ok(catalog().operations.includes('takeover'));
  assert.equal(calls.some(c => c.method === 'thread/resume'), false);
  await call('takeover');
  assert.equal(events.find(e => e.requestId === 'takeover').value.sessionId, a);
  assert.equal(catalog().writable, true); assert.ok(catalog().operations.includes('release'));
  await call('release');
  assert.equal(events.find(e => e.requestId === 'release').value.released, true);
  assert.equal(catalog().writable, false); assert.ok(catalog().operations.includes('takeover'));
  f.change('UPDATE threads SET project_id = ? WHERE id = ?', 'app-two', a);
  const count = calls.length; await call('takeover');
  assert.match(events.at(-1).error, /移出共享项目/); assert.equal(calls.length, count);
});

test('creation is acknowledged before catalog failures and polling cannot interrupt the first turn', async t => {
  const f = await fixture(t), events = [], loaded = new Set();
  const created = '32345678-1234-1234-1234-123456789abc';
  let finishTurn, startedTurn;
  const started = new Promise(resolve => { startedTurn = resolve; });
  const host = new CodexHost([f.id], e => events.push(e), () => {}, f.home, { codexWriteEnabled: true }, () => ({
    connect: async () => ({ codexHome: f.home }), close() {}, respond() {}, reject() {},
    request: async method => {
      if (method === 'thread/loaded/list') return { data: [...loaded], nextCursor: null };
      if (method === 'thread/start') {
        loaded.add(created);
        return { thread: { id: created, cwd: f.root, projectId: 'app-one', status: { type: 'idle' }, canAcceptDirectInput: true } };
      }
      if (method === 'thread/read') throw new Error('rollout is empty');
      if (method === 'turn/start') { startedTurn(); return new Promise(resolve => { finishTurn = resolve; }); }
      throw new Error('unexpected ' + method);
    },
  }));
  t.after(() => host.close()); await host.start();
  const writing = host.handle({ requestId: 'created', sessionId: f.id, op: 'create', args: { text: 'hello' } });
  await started;
  const polling = host.poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.some(e => e.type === 'agent-catalog' && e.items.length === 0), false);
  finishTurn({ turn: { id: 'first', status: 'inProgress' } });
  await Promise.all([writing, polling]);
  const result = events.findIndex(e => e.requestId === 'created');
  assert.deepEqual(events[result].value, { sessionId: created, sent: true });
  const failure = events.findIndex(e => e.type === 'agent-catalog' && e.items.length === 0);
  assert.ok(failure > result);
  assert.match(events[failure].detail, /rollout is empty/);
});

test('writable host advertises models/queue operations and transcript exposes public reasoning summary only', async t => {
  const f = await fixture(t);
  assert.equal(codexRow(event({ type: 'Reasoning', raw_content: 'SECRET', summary: ['Public summary'] }), 0).text, 'Public summary');
  assert.equal(codexRow(event({ type: 'Reasoning', raw_content: 'SECRET' }), 0), null);
  const events = [];
  const loaded = new Set([a]);
  const root = await realpath(f.root);
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', root, a);
  const sharedId = codexProjectId(root);
  const thread = { id: a, cwd: root, projectId: 'app-one', name: 'Live', status: { type: 'idle' }, canAcceptDirectInput: true, recencyAt: 1700000123 };
  const host = new CodexHost([sharedId], e => events.push(e), () => {}, f.home, { codexWriteEnabled: true }, () => ({
    connect: async () => ({ codexHome: f.home }),
    close() {},
    respond() {},
    reject() {},
    request: async method => {
      if (method === 'thread/loaded/list') return { data: [...loaded], nextCursor: null };
      if (method === 'thread/read') return { thread };
      if (method === 'model/list') return { data: [{ id: 'gpt-5', model: 'gpt-5', displayName: '6 Astra', isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [] }] };
      throw new Error('unexpected ' + method);
    },
  }));
  t.after(() => host.close());
  await host.start();
  const chatItem = events.filter(e => e.type === 'agent-catalog').at(-1).items.find(i => i.id === a);
  assert.equal(chatItem.updatedAt, 1700000123000);
  assert.ok(chatItem.operations.includes('models'));
  assert.ok(chatItem.operations.includes('queue'));
  assert.ok(chatItem.operations.includes('dequeue'));
  await host.handle({ requestId: 'm', sessionId: a, op: 'models', args: {} });
  assert.equal(events.find(e => e.requestId === 'm').value.defaultModel, 'gpt-5');
});

test('thread titles follow the App: its own name first, else the request without the attached-file preamble', async t => {
  const f = await fixture(t);
  const title = async () => (await codexThreads(f.home, [f.id]))[0].title;
  f.change('UPDATE threads SET title = ? WHERE id = ?', '# Files mentioned by the user:\n\n## codex-clipboard-1.png: /tmp/codex-clipboard-1.png\n\n## My request:\n帮我看看\n这个报错', a);
  // Older indexes have no name column.
  assert.equal(await title(), '帮我看看 这个报错');
  f.change('ALTER TABLE threads ADD COLUMN name TEXT');
  assert.equal(await title(), '帮我看看 这个报错');
  f.change('UPDATE threads SET name = ? WHERE id = ?', '修复截图里的报错', a);
  assert.equal(await title(), '修复截图里的报错');
  f.change('UPDATE threads SET name = ?, title = ? WHERE id = ?', '  ', '\n# Files mentioned by the user:\n\n## shot.png: /tmp/shot.png\n\n## My request:\n', a);
  assert.equal(await title(), 'shot.png');
});

test('read-only host detects active rollout turns across large tails, ignores false message markers, and clears on completion or abort', async t => {
  const f = await fixture(t), events = [];
  await appendFile(f.path(a), JSON.stringify({ type: 'event_msg', timestamp: '2026-12-07T04:14:13.147Z', payload: { type: 'task_started', turn_id: 'turn-1' } }) + '\n');
  // Pad > 16 KB after task_started and include literal "task_complete" inside a response_item to verify JSON event_msg parsing.
  const pad = Array.from({ length: 80 }, (_, i) => JSON.stringify({
    type: 'response_item',
    payload: { type: 'message', role: 'assistant', content: `output ${i} task_complete ${'x'.repeat(250)}` },
  })).join('\n') + '\n';
  await appendFile(f.path(a), pad);

  const host = new CodexHost([f.id], e => events.push(e), () => {}, f.home);
  t.after(() => host.close());
  await host.start();
  const latestItem = () => events.filter(e => e.type === 'agent-catalog').at(-1).items.find(i => i.id === a);
  assert.equal(latestItem().runStatus, 'active');

  await appendFile(f.path(a), JSON.stringify({ type: 'event_msg', timestamp: '2026-12-07T04:15:00.000Z', payload: { type: 'task_complete', turn_id: 'turn-1' } }) + '\n');
  await host.poll();
  assert.equal(latestItem().runStatus, undefined);

  await appendFile(f.path(a), JSON.stringify({ type: 'event_msg', timestamp: '2026-12-07T04:16:00.000Z', payload: { type: 'task_started', turn_id: 'turn-2' } }) + '\n');
  await host.poll();
  assert.equal(latestItem().runStatus, 'active');

  await appendFile(f.path(a), JSON.stringify({ type: 'event_msg', timestamp: '2026-12-07T04:16:10.000Z', payload: { type: 'turn_aborted', turn_id: 'turn-2' } }) + '\n');
  await host.poll();
  assert.equal(latestItem().runStatus, undefined);

  // Stale unclosed task_started and symlinked rollout files must safely return false.
  await appendFile(f.path(a), JSON.stringify({ type: 'event_msg', timestamp: '2026-12-07T04:17:00.000Z', payload: { type: 'task_started', turn_id: 'turn-3' } }) + '\n');
  const cache = new Map();
  assert.equal(await codexRolloutActive(f.home, { id: a, rollout: f.path(a) }, cache), true);
  assert.equal(await codexRolloutActive(f.home, { id: a, rollout: f.path(a) }, cache, { now: Date.now() + CODEX_ROLLOUT_STALE_MS + 1000 }), false);

  await rm(f.path(a));
  await symlink(f.path(b), f.path(a));
  await host.poll();
  assert.equal(latestItem().runStatus, undefined);
});

test('writable host updates catalog runStatus immediately on turn/started, turn/completed, and turn/start', async t => {
  const f = await fixture(t), root = await realpath(f.root), sharedId = codexProjectId(root), events = [];
  f.change('UPDATE threads SET cwd = ? WHERE id = ?', root, a);
  const metadata = new Map([[a, { id: a, cwd: root, projectId: 'app-one', name: 'Live', status: { type: 'idle' }, canAcceptDirectInput: true }]]);
  let callbacks;
  const host = new CodexHost([sharedId], e => events.push(e), () => {}, f.home, { codexWriteEnabled: true }, cb => {
    callbacks = cb;
    return {
      connect: async () => ({ codexHome: f.home }),
      close() {},
      respond() {},
      reject() {},
      request: async method => {
        if (method === 'thread/loaded/list') return { data: [a], nextCursor: null };
        if (method === 'thread/read' || method === 'thread/resume') return { thread: metadata.get(a) };
        if (method === 'thread/turns/list' || method === 'thread/items/list') return { data: [], nextCursor: null };
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress' } };
        throw new Error('unexpected ' + method);
      },
    };
  });
  t.after(() => host.close());
  await host.start();
  const item = () => events.filter(e => e.type === 'agent-catalog').at(-1).items.find(i => i.id === a);
  assert.equal(item().runStatus, 'idle');

  const countBefore = events.filter(e => e.type === 'agent-catalog').length;
  callbacks.notification('turn/started', { threadId: a, turn: { id: 'turn-0', status: 'inProgress' } });
  assert.equal(events.filter(e => e.type === 'agent-catalog').length, countBefore + 1);
  assert.equal(item().runStatus, 'active');

  callbacks.notification('turn/completed', { threadId: a, turn: { id: 'turn-0', status: 'completed' } });
  assert.equal(item().runStatus, 'idle');

  await host.handle({ requestId: 'msg', sessionId: a, op: 'message', args: { text: 'run task' } });
  assert.equal(item().runStatus, 'active');
});

test('codexRow and codexHistory parse FileChange add, update, and delete entries with relative paths and accurate counts', async t => {
  const f = await fixture(t);
  const [thread] = await codexThreads(f.home, [f.id]);
  const addedContent = Array.from({ length: 49 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const deletedContent = 'old1\nold2\n';
  const updatedDiff = '@@ -10,3 +10,4 @@\n context\n-removed\n+added 1\n+added 2\n';
  const turnId = 'turn-fc-1';

  await appendFile(f.path(a), [
    {
      type: 'event_msg',
      timestamp: '2026-12-07T04:20:00Z',
      payload: {
        type: 'item_completed',
        turn_id: turnId,
        item: {
          type: 'FileChange',
          status: 'completed',
          changes: {
            [join(f.root, '.github/workflows/build-client.yml')]: { type: 'add', content: addedContent },
            [join(f.root, 'README.md')]: { type: 'update', unified_diff: updatedDiff, move_path: null },
            [join(f.root, 'docs/old.md')]: { type: 'delete', content: deletedContent },
          },
        },
      },
    },
    {
      type: 'event_msg',
      timestamp: '2026-12-07T04:20:01Z',
      payload: {
        type: 'item_completed',
        turn_id: turnId,
        item: {
          type: 'FileChange',
          status: 'declined',
          changes: { [join(f.root, 'ignored.txt')]: { type: 'add', content: 'x\n' } },
        },
      },
    },
    {
      type: 'event_msg',
      timestamp: '2026-12-07T04:20:02Z',
      payload: {
        type: 'item_completed',
        turn_id: turnId,
        item: { type: 'AgentMessage', phase: 'final_answer', content: [{ type: 'Text', text: '已更新文件' }] },
      },
    },
  ].map(JSON.stringify).join('\n') + '\n');

  const page = await codexHistory(f.home, thread, {});
  const fc = page.messages.find(m => m.kind === 'fileChange');
  assert.ok(fc);
  assert.equal(fc.turnId, turnId);
  assert.deepEqual(
    fc.changes.map(c => ({ path: c.path, kind: c.kind, additions: c.additions, deletions: c.deletions })),
    [
      { path: '.github/workflows/build-client.yml', kind: 'add', additions: 49, deletions: 0 },
      { path: 'README.md', kind: 'update', additions: 2, deletions: 1 },
      { path: 'docs/old.md', kind: 'delete', additions: 0, deletions: 2 },
    ],
  );
  assert.match(fc.changes[0].diff, /^@@ -0,0 \+1,49 @@/);
  assert.equal(page.messages.some(m => m.text.includes('ignored.txt')), false);
  const answer = page.messages.at(-1);
  assert.equal(answer.turnId, turnId);
  assert.equal(answer.phase, 'final_answer');

  // Legacy mode ignores FileChange events.
  assert.equal(codexRow({
    type: 'event_msg',
    payload: { type: 'item_completed', item: { type: 'FileChange', changes: { 'a.txt': { type: 'add', content: 'hi\n' } } } },
  }, 0, 'legacy', f.root), null);
});

test('codexRow parses response_item request_user_input calls and answers for history timelines', () => {
  const callRow = codexRow({
    type: 'response_item',
    timestamp: '2026-12-07T08:00:00Z',
    payload: {
      type: 'function_call',
      call_id: 'call_abc',
      name: 'request_user_input',
      arguments: JSON.stringify({
        questions: [
          { id: 'dist', header: '分发', question: '是否公开安装包？', options: [{ label: '公开安装包（推荐）', description: '免登录' }] },
        ],
      }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-qa-1' },
    },
  }, 10);
  assert.equal(callRow?.kind, 'userInput');
  assert.equal(callRow?.callId, 'call_abc');
  assert.equal(callRow?.turnId, 'turn-qa-1');
  assert.equal(callRow?.qa?.[0].question, '是否公开安装包？');

  const answerRow = codexRow({
    type: 'response_item',
    timestamp: '2026-12-07T08:00:10Z',
    payload: {
      type: 'function_call_output',
      call_id: 'call_abc',
      output: JSON.stringify({ answers: { dist: { answers: ['公开安装包（推荐）'] } } }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-qa-1' },
    },
  }, 20);
  assert.equal(answerRow?.kind, 'userInputAnswer');
  assert.equal(answerRow?.callId, 'call_abc');
  assert.deepEqual(answerRow?.answers, { dist: ['公开安装包（推荐）'] });

  const skippedRow = codexRow({
    type: 'response_item',
    timestamp: '2026-12-07T08:00:15Z',
    payload: {
      type: 'function_call_output',
      call_id: 'call_skip',
      output: JSON.stringify({ answers: {} }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-qa-2' },
    },
  }, 30);
  assert.equal(skippedRow?.kind, 'userInputAnswer');
  assert.equal(skippedRow?.callId, 'call_skip');
  assert.deepEqual(skippedRow?.answers, {});
});

test('codexRolloutUserInputs reads persisted Q&A incrementally and updates as answers append', async t => {
  const f = await fixture(t);
  const id = '019d5a00-0000-7000-8000-000000000099';
  const rollout = join(f.home, 'sessions', '2026', '12', '09', `rollout-${id}.jsonl`);
  await mkdir(join(f.home, 'sessions', '2026', '12', '09'), { recursive: true });
  const callLine = JSON.stringify({
    type: 'response_item',
    timestamp: '2026-12-09T03:13:33.488Z',
    payload: {
      type: 'function_call',
      call_id: 'call_live_1',
      name: 'request_user_input',
      arguments: JSON.stringify({
        questions: [{ id: 'skill', header: '技能偏好', question: '最想学哪项技能？', options: [{ label: '外语会话 (Recommended)', description: '聊天' }] }],
      }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-live-1' },
    },
  });
  await writeFile(rollout, [
    JSON.stringify({ type: 'session_meta', payload: { id, cwd: f.root } }),
    callLine,
  ].join('\n') + '\n');

  const cache = new Map();
  const thread = { id, cwd: f.root, rollout, historyMode: 'paginated' };
  const pendingRows = await codexRolloutUserInputs(f.home, thread, cache);
  assert.equal(pendingRows.length, 1);
  assert.equal(pendingRows[0].id, 'turn-live-1:userInput:call_live_1');
  assert.equal(pendingRows[0].status, 'inProgress');
  assert.equal(pendingRows[0].qa?.[0].answer, undefined);

  // Append the answer in-place to exercise the incremental offset scan path.
  const answerLine = JSON.stringify({
    type: 'response_item',
    timestamp: '2026-12-09T03:40:13.271Z',
    payload: {
      type: 'function_call_output',
      call_id: 'call_live_1',
      output: JSON.stringify({ answers: { skill: { answers: ['外语会话 (Recommended)'] } } }),
      internal_chat_message_metadata_passthrough: { turn_id: 'turn-live-1' },
    },
  });
  await appendFile(rollout, answerLine + '\n');

  const answeredRows = await codexRolloutUserInputs(f.home, thread, cache);
  assert.equal(answeredRows.length, 1);
  assert.equal(answeredRows[0].status, 'completed');
  assert.equal(answeredRows[0].qa?.[0].answer, '外语会话 (Recommended)');
  assert.ok(answeredRows[0].startedAt && answeredRows[0].completedAt && answeredRows[0].completedAt > answeredRows[0].startedAt);
});
