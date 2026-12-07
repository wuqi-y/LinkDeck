import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseModelConfig, generateReleaseNotes, releaseChanges } from '../scripts/release-notes.ts';
import { releaseFixture } from './helpers/updates.mjs';

const env = { RELEASE_LLM_BASE_URL: 'https://model.example/anthropic', RELEASE_LLM_API_KEY: 'test-secret-key' };
const input = { version: '0.2.0', files: releaseFixture().release.files.slice(0, 2), changes: 'feat: support version history', env };
const anthropic = text => new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
test('model settings default to Anthropic/qwen-plus and normalize gateway URLs without leaking credentials', () => {
  const config = releaseModelConfig(env);
  assert.equal(config.model, 'qwen-plus'); assert.equal(config.protocol, 'anthropic');
  assert.equal(config.url.href, 'https://model.example/anthropic/v1/messages');
  for (const base of ['https://model.example/v1/', 'https://model.example/v1/messages']) {
    assert.equal(releaseModelConfig({ ...env, RELEASE_LLM_BASE_URL: base }).url.href, 'https://model.example/v1/messages');
  }
  const openai = releaseModelConfig({ ...env, RELEASE_LLM_PROTOCOL: 'openai', RELEASE_LLM_BASE_URL: 'https://model.example/compatible-mode/v1', RELEASE_LLM_MODEL: 'custom-model' });
  assert.equal(openai.url.href, 'https://model.example/compatible-mode/v1/chat/completions'); assert.equal(openai.model, 'custom-model');
  assert.throws(() => releaseModelConfig({}), /BASE_URL/);
  assert.throws(() => releaseModelConfig({ ...env, RELEASE_LLM_PROTOCOL: 'unknown' }), /只支持/);
  for (const base of ['not-a-url', 'http://remote.example', 'https://user:secret@model.example', 'https://model.example/?api_key=secret', 'https://model.example/v1/chat/completions']) {
    assert.throws(() => releaseModelConfig({ ...env, RELEASE_LLM_BASE_URL: base }));
  }
  assert.equal(releaseModelConfig({ ...env, RELEASE_LLM_BASE_URL: 'http://127.0.0.1:1234' }).url.protocol, 'http:');
});
test('Anthropic and OpenAI requests use their own auth, message format and response parser', async () => {
  const notes = await generateReleaseNotes({ ...input, fetchImpl: async (url, options) => {
    assert.equal(url.href, 'https://model.example/anthropic/v1/messages');
    assert.equal(options.headers['x-api-key'], env.RELEASE_LLM_API_KEY);
    assert.equal(options.headers['anthropic-version'], '2023-06-01');
    assert.equal(options.headers.authorization, undefined);
    assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'qwen-plus'); assert.equal(body.stream, false); assert.ok(body.max_tokens > 0);
    assert.equal(body.messages[0].role, 'user'); assert.equal(typeof body.system, 'string');
    assert.ok(!options.body.includes(env.RELEASE_LLM_API_KEY));
    assert.deepEqual(JSON.parse(body.messages[0].content).targets, ['darwin/x64']);
    return anthropic('  - 支持读取版本历史。  ');
  } });
  assert.equal(notes, '- 支持读取版本历史。');
  assert.equal(await generateReleaseNotes({ ...input, env: { ...env, RELEASE_LLM_PROTOCOL: 'openai' }, fetchImpl: async (_url, options) => {
    assert.equal(options.headers.authorization, `Bearer ${env.RELEASE_LLM_API_KEY}`);
    assert.equal(options.headers['x-api-key'], undefined);
    const body = JSON.parse(options.body);
    assert.equal(body.messages[0].role, 'system'); assert.equal(body.messages[1].role, 'user');
    assert.equal(body.system, undefined);
    return new Response(JSON.stringify({ choices: [{ message: { content: '- 更新说明' }, finish_reason: 'stop' }] }));
  } }), '- 更新说明');
});
test('provider failures, truncated output and invalid responses never produce fallback release notes', async () => {
  const cases = [
    [() => new Response(env.RELEASE_LLM_API_KEY, { status: 401 }), /HTTP 401/],
    [() => new Response('invalid json'), /无效 JSON/],
    [() => anthropic('   '), /为空/],
    [() => anthropic(env.RELEASE_LLM_API_KEY), /密钥/],
    [() => anthropic('x'.repeat(50_001)), /过长/],
    [() => new Response('x'.repeat(1024 * 1024 + 1)), /1 MiB/],
    [() => new Response(JSON.stringify({ content: [{ type: 'text', text: 'partial' }], stop_reason: 'max_tokens' })), /截断/],
    [() => { throw new Error('secret upstream details'); }, /连接失败/],
  ];
  for (const [response, pattern] of cases) {
    await assert.rejects(generateReleaseNotes({ ...input, fetchImpl: async () => response() }), error => {
      assert.match(error.message, pattern); assert.ok(!error.message.includes(env.RELEASE_LLM_API_KEY)); return true;
    });
  }
});
test('Git context uses release tags and metadata without source contents or environment files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'release-context-')); t.after(() => rm(root, { recursive: true, force: true }));
  const git = args => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init']); git(['config', 'user.name', 'Release Test']); git(['config', 'user.email', 'test@example.invalid']);
  await mkdir(join(root, 'client')); await writeFile(join(root, 'client/main.ts'), 'const token = "source-private-value";\n');
  git(['add', '.']); git(['commit', '-m', 'initial history']); git(['tag', 'v0.1.0']);
  await writeFile(join(root, 'client/main.ts'), 'const token = "new-private-value";\n');
  git(['add', '.']); git(['commit', '-m', 'feat: add release history']);
  await writeFile(join(root, '.env'), 'SECRET=never-send-this\n');
  await writeFile(join(root, 'client/new.ts'), 'another-private-value');
  const changes = await releaseChanges(root, '0.1.0');
  assert.match(changes, /v0.1.0/); assert.match(changes, /add release history/); assert.match(changes, /client\/new.ts/);
  for (const secret of ['initial history', 'private-value', 'never-send-this', 'test@example.invalid', '.env']) assert.ok(!changes.includes(secret));
});
