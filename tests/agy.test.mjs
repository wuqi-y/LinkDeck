import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { history, conversations, readHistoryImage } from '../client/agy/store.ts';
import { checkAgyCall } from '../shared/agy.ts';

const id = '01234567-89ab-4def-8abc-0123456789ab';
async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'remote-ssh-agy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('only selected projects are indexed, including SQL metacharacters as data', async t => {
  const root = await temp(t);
  const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries(conversation_id,project_id,title,last_modified_time)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?)').run(id,'workspace','example',1);
  db.close();
  assert.deepEqual(await conversations(root, []), []);
  assert.deepEqual(await conversations(root, ["' OR 1=1 --"]), []);
  assert.equal((await conversations(root, ['workspace']))[0].id, id);
});

test('history pages meet exactly at record boundaries and omit prompt metadata and partial writes', async t => {
  const root = await temp(t), dir = join(root, 'brain', id, '.system_generated/logs');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'transcript.jsonl');
  const rows = Array.from({length: 190}, (_, n) => ({ type: 'USER_INPUT', content: '<USER_REQUEST>测试' + n + 'x'.repeat(1000) + '</USER_REQUEST><ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>' }));
  rows.splice(90, 0, { type: 'GENERIC', content: 'private'.repeat(22_000) });
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n{"type":"PLANNER_RESPONSE"');
  const latest = await history(root, id, {});
  assert.deepEqual(await history(root, id, {version: latest.version}), { unchanged: true });
  let page = latest;
  const messages = [...page.messages];
  while (page.before) {
    const offset = page.before;
    page = await history(root, id, {before: offset});
    assert.ok(page.before < offset);
    messages.unshift(...page.messages);
  }
  assert.equal(messages.length, 190);
  assert.equal(new Set(messages.map(m => m.offset)).size, 190);
  assert.ok(messages.every((m,i) => m.text.startsWith('测试' + i) && !m.text.includes('private')));
  await appendFile(file, ',"content":"回复","thinking":"private"}\n');
  assert.equal((await history(root, id, {version:latest.version})).messages.at(-1).text, '回复');
  await assert.rejects(history(root, '../escape', {}), /无效/);
  await rm(file); await symlink(join(root,'elsewhere'), file);
  await writeFile(join(root, 'elsewhere'), '[]');
  await assert.rejects(history(root, id, {}), /路径异常/);
});

test('saved image-only turns expose preview references scoped to their conversation', async t => {
  const root = await temp(t), chat = join(root, 'brain', id);
  const logs = join(chat, '.system_generated', 'logs'), uploads = join(chat, '.user_uploaded');
  await mkdir(logs, { recursive: true }); await mkdir(uploads);
  const name = 'media_1796631437299_90991e40.png', reference = 'agy-image/' + name;
  const other = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wl2sAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(uploads, name), data);
  await writeFile(join(logs, 'transcript.jsonl'), JSON.stringify({ type: 'USER_INPUT', step_index: 0,
    content: '<USER_REQUEST></USER_REQUEST><ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>',
    media: [{ mime_type: 'image/png', uri: join(uploads, name) }, { mime_type: 'image/png', uri: `file:///brain/tempmediaStorage/${name}` },
      { mime_type: 'image/png', uri: `C:/brain/${other}/.user_uploaded/media_1796631437299_abcdefab.png` }],
  }) + '\n');
  const page = await history(root, id, {});
  assert.deepEqual(page.messages.map(({ text, images }) => ({ text, images })), [{ text: '', images: [reference] }]);
  const image = await readHistoryImage(root, id, reference, {});
  assert.deepEqual([image.path, image.mime, image.data], [reference, 'image/png', data.toString('base64')]);
  await assert.rejects(readHistoryImage(root, id, 'agy-image/../' + name, {}), /引用无效/);
  await assert.rejects(readHistoryImage(root, other, reference, {}), /文件已不存在/);
  await mkdir(join(root, 'brain', other));
  await symlink(uploads, join(root, 'brain', other, '.user_uploaded'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readHistoryImage(root, other, reference, {}), /路径异常/);
});

const runtime = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:12345', ANTIGRAVITY_CSRF_TOKEN: 'fixture' };
const model = { modelId: 'sample-high', label: 'Sample (High)', modelOrAlias: { model: 'MODEL_SAMPLE' } };
const modelResponse = () => Response.json({ clientModelConfigs: [model, { ...model, modelId: 'unavailable', disabled: true }],
  defaultOverrideModelConfig: { modelOrAlias: model.modelOrAlias } });

test('the composer appends a new user turn to the same cascade with the selected model', async () => {
  const { sendMessage, modelOptions } = await import('../client/agy/sidecar/message.ts');
  const text = "你好\n'quoted' $HOME ; echo";
  let turns = 0;
  const request = async (url, options) => {
    if (url.endsWith('/GetCascadeModelConfigData')) return modelResponse();
    if (url.endsWith('/GetTrajectoryTurns')) {
      assert.deepEqual(JSON.parse(options.body), { cascadeId: id, stepIndices: [0] });
      return Response.json({ turns: [{ firstStep: { userInput: {
        userConfig: { plannerConfig: { planModel: 'OLD', noToolSummary: true } }, userAgentSpec: { name: 'Existing agent' },
      } } }] });
    }
    assert.equal(new URL(url).pathname, '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage');
    const body = JSON.parse(options.body);
    assert.equal(body.cascadeId, id);
    assert.deepEqual(body.items, [{ text }]);
    assert.match(body.clientMessageId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(body.cascadeConfig.plannerConfig, { planModel: 'MODEL_SAMPLE', noToolSummary: true });
    assert.deepEqual(body.customAgentSpec, { name: 'Existing agent' });
    turns++;
    return Response.json({});
  };
  assert.deepEqual(await modelOptions(runtime, request), { selected: model.modelId,
    models: [{ id: model.modelId, family: 'Sample', variant: 'High', tag: '' }] });
  assert.deepEqual(await sendMessage({ id, text, model: model.modelId }, runtime, request), { id });
  await assert.rejects(sendMessage({ id:'other', text }, runtime, request));
  await assert.rejects(sendMessage({ id, text:'\u0000' }, runtime, request));
  await assert.rejects(sendMessage({ id, text, model: 'unavailable' }, runtime, request), /模型/);
  assert.equal(turns, 1);
});

test('stopping cancels the running invocation and follow-ups can queue or interrupt', async () => {
  const { cancelCascade, sendMessage } = await import('../client/agy/sidecar/message.ts');
  const seen = [];
  const request = async (url, options) => {
    seen.push([new URL(url).pathname.split('/').pop(), JSON.parse(options.body)]);
    if (url.endsWith('/GetCascadeModelConfigData')) return modelResponse();
    if (url.endsWith('/GetTrajectoryTurns')) return Response.json({ turns: [{ firstStep: { userInput: {} } }] });
    return Response.json({});
  };
  assert.deepEqual(await cancelCascade({ id }, runtime, request), { id, stopped: true });
  assert.deepEqual(seen[0], ['CancelCascadeInvocation', { cascadeId: id, killBackgroundTasks: true }]);
  await assert.rejects(cancelCascade({ id: 'not-a-uuid' }, runtime, request), /会话 ID 无效/);
  for (const [delivery, strategy] of [['queue', 'MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE'], ['now', 'MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION']]) {
    seen.length = 0;
    await sendMessage({ id, text: 'follow up', model: model.modelId, delivery }, runtime, request);
    const body = seen.find(([method]) => method === 'SendUserCascadeMessage')[1];
    assert.equal(body.deliveryStrategy, strategy);
  }
  seen.length = 0;
  await sendMessage({ id, text: 'follow up', model: model.modelId }, runtime, request);
  assert.equal(seen.find(([method]) => method === 'SendUserCascadeMessage')[1].deliveryStrategy, undefined);
});

test('conversation model selection supports aliases and preserves the last input settings', async () => {
  const { sendMessage, modelOptions } = await import('../client/agy/sidecar/message.ts');
  const alias = { modelId: 'alias-model', label: 'Alias model', modelOrAlias: { alias: 'MODEL_ALIAS_TEST' } };
  let disabled = false;
  const request = async (url, options) => {
    if (url.endsWith('/GetCascadeModelConfigData')) return Response.json({ clientModelConfigs: [model, { ...alias, disabled }], defaultOverrideModelConfig: model });
    if (url.endsWith('/GetTrajectoryTurns')) {
      assert.deepEqual(JSON.parse(options.body).stepIndices, [51]);
      return Response.json({ turns: [{ firstStep: { userInput: { userConfig: { plannerConfig: {
        requestedModel: alias.modelOrAlias, modelName: 'previous label', noToolSummary: true,
      } } } } }] });
    }
    assert.ok(url.endsWith('/SendUserCascadeMessage'));
    assert.deepEqual(JSON.parse(options.body).cascadeConfig.plannerConfig, { requestedModel: alias.modelOrAlias, noToolSummary: true });
    return Response.json({});
  };
  assert.equal((await modelOptions(runtime, request, { id, lastInput: 51 })).selected, alias.modelId);
  await sendMessage({ id, lastInput: 51, text: 'next', model: alias.modelId }, runtime, request);
  disabled = true;
  assert.equal((await modelOptions(runtime, request, { id, lastInput: 51 })).selected, '');
  await assert.rejects(sendMessage({ id, text: 'next' }, runtime, async url => {
    assert.ok(url.endsWith('/GetTrajectoryTurns'));
    return Response.json({ turns: [] });
  }), /原会话的用户配置/);
});

test('Orchestrator choices use the native roles, effort labels, and first-turn model configuration', async () => {
  const { createConversation, modelOptions, sendMessage } = await import('../client/agy/sidecar/message.ts');
  const spec = (modelId, label, value, disabled = false) => ({ modelId, label, modelOrAlias: { model: value }, disabled });
  const models = [spec('gemini-4-neon-xhigh', 'Gemini 4 Neon (XHigh)', 'NEON_EXTRA_HIGH'),
    spec('gemini-4-neon-high', 'Gemini 4 Neon (High)', 'NEON_HIGH'),
    spec('gemini-4-neon-low', 'Gemini 4 Neon (Low)', 'NEON_LOW'),
    spec('gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)', 'HYDROGEN_HIGH'),
    spec('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', 'LEGACY'),
    spec('claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)', 'OPUS_MEDIUM'),
    spec('claude-opus-5-5-high', 'Claude Opus 5.5 (High)', 'OPUS_HIGH', true)];
  const group = (displayName, levels) => ({ displayName, supportedThinkingLevels: levels.map(([thinkingSuffix, thinkingDisplayName]) => ({ thinkingSuffix, thinkingDisplayName })) });
  const groupedModels = {
    'gemini-4-neon': group('Gemini 4 Neon', [['low', 'Low'], ['high', 'High'], ['xhigh', 'Extra High']]),
    'gemini-4-hydrogen': group('Gemini 4 Hydrogen', [['high', 'High']]),
    'claude-opus-5-5': group('Claude Opus 5.5', [['medium', 'Medium'], ['high', 'High']]),
  };
  const roles = { orchestrators: ['gemini-4-neon', 'gemini-4-argon', 'claude-opus-5-5'], executors: ['gemini-4-hydrogen'] };
  const userInput = { userConfig: { plannerConfig: { planModel: 'NEON_EXTRA_HIGH', planExecuteConfig: { executionModel: 'HYDROGEN_HIGH' } } },
    userAgentSpec: { builtinAgent: { defaultAgent: { planExecute: true } } } };
  const calls = [];
  let cascadeId;
  const request = async (url, options) => {
    const method = url.split('/').at(-1), body = JSON.parse(options.body);
    if (method === 'GetCascadeModelConfigData') return Response.json({ clientModelConfigs: models, groupedModels, defaultOverrideModelConfig: models[4] });
    if (method === 'GetMendelFlags') return Response.json({ experimentConfig: { experiments: [
      { keyString: 'enable-orchestrator-model-selection' }, { keyString: 'orchestrator-model-roles', string: JSON.stringify(roles) },
    ] } });
    if (method === 'GetTrajectoryTurns') return Response.json({ turns: [{ firstStep: { userInput } }] });
    if (method === 'StartCascade') {
      cascadeId = body.cascadeId;
      return Response.json({ cascadeId });
    }
    if (method === 'GetConversationMetadata') return Response.json({ metadata: { projectId: 'shared' } });
    if (method === 'JetboxWriteSummary') return Response.json({});
    assert.equal(method, 'SendUserCascadeMessage');
    calls.push(body);
    return Response.json({});
  };
  const options = await modelOptions(runtime, request, { id });
  assert.equal(options.selected, 'orchestrator:gemini-4-neon-xhigh');
  assert.equal((await modelOptions(runtime, request)).selected, 'orchestrator:gemini-4-neon-high');
  assert.deepEqual(options.models.filter(option => option.family === 'Orchestrator').map(option => [option.planner, option.variant]),
    [['Gemini 4 Neon', 'Low'], ['Gemini 4 Neon', 'High'], ['Gemini 4 Neon', 'Extra High'], ['Claude Opus 5.5', 'Medium']]);

  const model = 'orchestrator:claude-opus-5-5-medium';
  await sendMessage({ id, text: 'continue', model }, runtime, request);
  assert.deepEqual(await createConversation({ projectId: 'shared', text: 'first', model }, runtime, request), { id: cascadeId });
  assert.deepEqual(calls.map(call => call.cascadeConfig.plannerConfig), Array(2).fill({ planModel: 'OPUS_MEDIUM', planExecuteConfig: { executionModel: 'HYDROGEN_HIGH' } }));
  assert.ok(calls.every(call => call.customAgentSpec.builtinAgent.defaultAgent.planExecute));
  await sendMessage({ id, text: 'direct', model: 'gemini-4-neon-high' }, runtime, request);
  assert.deepEqual(calls.at(-1).cascadeConfig.plannerConfig, { planModel: 'NEON_HIGH' });
  assert.equal(calls.at(-1).customAgentSpec.builtinAgent.defaultAgent.planExecute, false);
  await assert.rejects(sendMessage({ id, text: 'invalid', model: 'orchestrator:gemini-4-hydrogen-high' }, runtime, request), /模型已不可用/);
  assert.equal(calls.length, 3);
});

test('only generic panel operations are eligible for forwarding and tools require control', () => {
  const item = { kind: 'plugin', writable: true };
  assert.throws(() => checkAgyCall(item, 'resources/read', { uri: 'file:///x' }));
  assert.throws(() => checkAgyCall(item, 'tool', { name: 'x', arguments: [] }));
  assert.equal(checkAgyCall(item, 'tool', { name: 'new_tool' }), true);
  assert.equal(checkAgyCall(item, 'launch'), true);
  assert.throws(() => checkAgyCall({ kind:'chat', writable:false }, 'message', { text:'hello' }), /无法投递/);
  // Stopping and choosing a delivery are write operations, so a read-only entry rejects both.
  assert.equal(checkAgyCall({ kind:'chat', writable:true }, 'stop'), true);
  assert.throws(() => checkAgyCall({ kind:'chat', writable:false }, 'stop'), /无法停止/);
  assert.equal(checkAgyCall({ kind:'chat', writable:true }, 'message', { text:'hello', delivery:'queue' }), true);
  assert.throws(() => checkAgyCall({ kind:'chat', writable:true }, 'message', { text:'hello', delivery:'later' }), /投递方式无效/);
  assert.throws(() => checkAgyCall({ kind:'project', writable:true }, 'create', { text:'hello', delivery:'now' }), /投递方式无效/);
  // Reading the queue is free; removing an entry is a write and needs a message id.
  assert.equal(checkAgyCall({ kind:'chat', writable:false }, 'queue'), false);
  assert.equal(checkAgyCall({ kind:'chat', writable:true }, 'dequeue', { messageId:'msg-1' }), true);
  assert.throws(() => checkAgyCall({ kind:'chat', writable:false }, 'dequeue', { messageId:'msg-1' }), /无法调整排队/);
  assert.throws(() => checkAgyCall({ kind:'chat', writable:true }, 'dequeue', {}), /排队消息/);
});

test('the queue card reads pending agent messages and ignores malformed frames', async () => {
  const { queuedText, queuedFromUpdate, queuedFromFrame } = await import('../client/agy/sidecar/queue.ts');
  const vint = n => { const out = []; while (n > 127) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); return Buffer.from(out); };
  const enc = (field, bytes) => Buffer.concat([vint((field << 3) | 2), vint(bytes.length), bytes]);
  const queued = enc(19, enc(3, enc(1, Buffer.from('后续消息 321', 'utf8'))));
  assert.equal(queuedText(queued.toString('base64')), '后续消息 321');
  const body = { update: { pendingAgentMessagesUpdate: { pendingAgentMessages: [
    { id: 'm1', deliveryStrategy: 'MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE', stepPayload: queued.toString('base64') },
    { id: 'm2', deliveryStrategy: 1, payload: { stepPayload: enc(19, enc(3, enc(1, Buffer.from('interrupt')))).toString('base64') } },
    { id: '', payload: { stepPayload: queued.toString('base64') } },
    { id: 'm3', payload: { content: 'not a step' } },
  ] } } };
  assert.deepEqual(queuedFromUpdate(body), [
    { id: 'm1', text: '后续消息 321', delivery: 'queue' },
    { id: 'm2', text: 'interrupt', delivery: 'now' },
  ]);
  const json = Buffer.from(JSON.stringify(body));
  const frame = Buffer.concat([Buffer.from([0, 0, 0, 0, 0]), json]);
  frame.writeUInt32BE(json.length, 1);
  assert.deepEqual(queuedFromFrame(frame), queuedFromUpdate(body));
  // An end frame carries no snapshot, so the card stays empty rather than erroring.
  assert.deepEqual(queuedFromFrame(Buffer.from([2, 0, 0, 0, 0])), []);
  assert.throws(() => queuedFromFrame(Buffer.concat([Buffer.from([0, 0, 0, 0, 4]), Buffer.from('{}')])), /不完整/);
});

test('project creation submits the first message and selected model to the local ConversationService', async () => {
  const { createConversation } = await import('../client/agy/sidecar/message.ts');
  const env = runtime;
  const args = { projectId: 'shared', text: 'first\nmessage', model: model.modelId };
  let calls = 0;
  const request = async (url, options) => {
    if (url.endsWith('/GetCascadeModelConfigData')) return modelResponse();
    calls++;
    assert.equal(url, 'http://127.0.0.1:12345/product.v1.ConversationService/CreateConversation');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-antigravity-csrf-token'], env.ANTIGRAVITY_CSRF_TOKEN);
    assert.deepEqual(JSON.parse(options.body), { projectId: 'shared', model: model.modelId, prompt: [{ text: args.text }] });
    return Response.json({ conversation: { id, metadata: { projectId: 'shared' } } });
  };
  assert.deepEqual(await createConversation(args, env, request), { id });
  await assert.rejects(createConversation({ ...args, model: 'invalid' }, env, request), /模型/);
  await assert.rejects(createConversation(args, { ...env, ANTIGRAVITY_LS_ADDRESS: 'other:123' }, request), /未连接/);
  assert.equal(calls, 1);
  await assert.rejects(createConversation({ ...args, model: undefined }, env, async () => Response.json({ conversation: { id, metadata: { projectId: 'another' } } })), /所属项目/);
});

test('new conversations send Web attachments in the first user turn with the selected model', async t => {
  const { createConversation } = await import('../client/agy/sidecar/message.ts');
  const dir = await temp(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wl2sAAAAASUVORK5CYII=';
  const notes = Buffer.from('a file attached from Web').toString('base64');
  const attachments = [
    { path: join(dir, 'shot.png'), name: 'shot.png', mime: 'image/png', image: true },
    { path: join(dir, 'notes.txt'), name: 'notes.txt', mime: 'text/plain', image: false },
  ];
  await Promise.all(attachments.map(({ path }, index) => writeFile(path, index ? notes : png, 'base64')));
  const alias = { modelId: 'alias-model', modelOrAlias: { alias: 'MODEL_ALIAS_TEST' } };
  for (const [choice, text] of [[model, '看这两个附件'], [alias, ''], [alias, ' \n ']]) {
    const calls = [];
    let cascadeId;
    const request = async (url, options) => {
      const method = url.split('/').at(-1), body = JSON.parse(options.body);
      calls.push(method);
      if (method === 'GetCascadeModelConfigData') return Response.json({ clientModelConfigs: [choice] });
      if (method === 'SaveMediaAsArtifact') {
        const { description, inlineData } = body.media;
        assert.equal(inlineData, description === 'shot.png' ? png : notes);
        return Response.json({ uri: `file:///brain/tempmediaStorage/${description}` });
      }
      if (method === 'StartCascade') {
        cascadeId = body.cascadeId;
        assert.match(cascadeId, /^[a-f0-9-]{36}$/);
        assert.deepEqual(body.projectEnvConfig, { projectId: 'shared', defaultProjectEnvironment: {} });
        assert.equal(body.requestedModel, choice.modelOrAlias.model);
        return Response.json({ cascadeId });
      }
      if (method === 'GetConversationMetadata') {
        assert.deepEqual(body, { conversationId: cascadeId });
        return Response.json({ metadata: { projectId: 'shared', environmentId: 'local', workspaceUris: ['file:///workspace'] } });
      }
      assert.equal(body.cascadeId, cascadeId);
      if (method === 'JetboxWriteSummary') {
        assert.deepEqual(body.summary.trajectoryMetadata, { projectId: 'shared', environmentId: 'local', workspaceUris: ['file:///workspace'] });
        return Response.json({});
      }
      assert.equal(method, 'SendUserCascadeMessage');
      assert.deepEqual(body.items, text.trim() ? [{ text }] : []);
      assert.deepEqual(body.cascadeConfig.plannerConfig, choice === model ? { planModel: 'MODEL_SAMPLE' } : { requestedModel: alias.modelOrAlias });
      assert.deepEqual(body.media, [
        { mimeType: 'image/png', description: 'shot.png', inlineData: png, uri: 'file:///brain/tempmediaStorage/shot.png' },
        { mimeType: 'text/plain', description: 'notes.txt', displayName: 'notes.txt', inlineData: '', uri: 'file:///brain/tempmediaStorage/notes.txt' },
      ]);
      return Response.json({});
    };
    assert.deepEqual(await createConversation({ projectId: 'shared', text, model: choice.modelId, attachments }, runtime, request), { id: cascadeId });
    assert.deepEqual(calls, ['GetCascadeModelConfigData', 'SaveMediaAsArtifact', 'SaveMediaAsArtifact', 'StartCascade', 'GetConversationMetadata', 'JetboxWriteSummary', 'SendUserCascadeMessage']);
  }
});

test('a failed media upload or wrong project stops first-turn delivery, and a rejected send identifies the created conversation', async t => {
  const { createConversation } = await import('../client/agy/sidecar/message.ts');
  const path = join(await temp(t), 'notes.txt');
  await writeFile(path, 'test');
  const args = { projectId: 'shared', text: '', attachments: [{ path, name: 'notes.txt', mime: 'text/plain', image: false }] };
  for (const [failure, expected] of [['SaveMediaAsArtifact', /SaveMediaAsArtifact/], ['GetConversationMetadata', /未确认新会话所属项目/], ['SendUserCascadeMessage', /首条消息未获确认.*SendUserCascadeMessage/]]) {
    let cascadeId;
    const calls = [];
    await assert.rejects(createConversation(args, runtime, async (url, options) => {
      const method = url.split('/').at(-1);
      calls.push(method);
      if (method === 'GetConversationMetadata') return Response.json({ metadata: { projectId: failure === method ? 'other' : 'shared' } });
      if (method === failure) return new Response(null, { status: 500 });
      if (method === 'SaveMediaAsArtifact') return Response.json({ uri: 'file:///brain/tempmediaStorage/notes.txt' });
      if (method === 'StartCascade') {
        cascadeId = JSON.parse(options.body).cascadeId;
        return Response.json({ cascadeId });
      }
      assert.equal(method, 'JetboxWriteSummary');
      return Response.json({});
    }), error => expected.test(error.message) && (!cascadeId || error.message.includes(cascadeId)));
    assert.equal(calls.at(-1), failure);
  }
});

test('newly indexed conversations become readable as soon as their transcript appears', async t => {
  const dir = await temp(t);
  const first = await history(dir, id, {});
  assert.deepEqual(first.messages, []);
  assert.deepEqual(await history(dir, id, { version: first.version }), { unchanged: true });
  const logs = join(dir, 'brain', id, '.system_generated/logs');
  await mkdir(logs, { recursive: true });
  await writeFile(join(logs, 'transcript.jsonl'), JSON.stringify({ type: 'USER_INPUT', content: 'first' }) + '\n');
  assert.equal((await history(dir, id, { version: first.version })).messages[0].text, 'first');
});

test('sidecar readiness requires a working authenticated conversation service', async () => {
  const { probeRuntime } = await import('../client/agy/sidecar/message.ts');
  const env = { ANTIGRAVITY_LS_ADDRESS: 'localhost:12345', ANTIGRAVITY_CSRF_TOKEN: 'fixture' };
  await assert.rejects(probeRuntime(env, async () => new Response(null, { status: 403 })), /403/);
  await probeRuntime(env, async (url, options) => {
    assert.equal(new URL(url).pathname, '/product.v1.ConversationService/ListConversations');
    assert.deepEqual(JSON.parse(options.body), { pageSize: 1 });
    return Response.json({});
  });
});

test('history keeps visible execution details and system messages while omitting internal context', async t => {
  const dir = await temp(t), logs = join(dir, 'brain', id, '.system_generated/logs');
  await mkdir(logs, { recursive: true });
  const rows = [
    { type: 'PLANNER_RESPONSE', step_index: 4, thinking: 'private', tool_calls: [
      { name: 'edit_file', args: { Path: '"/tmp/example.json"', Replacement: '"private"' } }] },
    { type: 'GENERIC', step_index: 5, status: 'DONE', content: 'Created At: 2026-12-02T09:11:03Z\nCompleted At: 2026-12-02T09:11:05Z\nMade 1 replacement in /tmp/example.json starting at line 2 (+2/-1 lines).\nFile updated.' },
    { type: 'SYSTEM_MESSAGE', content: '<SYSTEM_MESSAGE>private</SYSTEM_MESSAGE>' },
    { type: 'SYSTEM_MESSAGE', content: '<SYSTEM_MESSAGE>\n[Message] timestamp=now sender=system priority=high content=上次的问题\n</SYSTEM_MESSAGE>' },
  ];
  await writeFile(join(logs,'transcript.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const { messages } = await history(dir, id, {});
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[0].calls, [{ name: 'edit_file', title: 'example.json', path: '/tmp/example.json' }]);
  assert.equal(messages[1].end - messages[1].at, 2000);
  assert.equal(messages[1].added, 2);
  assert.match(messages[1].output, /File updated\.$/);
  assert.equal(messages[2].text, '上次的问题');
  assert.doesNotMatch(JSON.stringify(messages), /private/);
});

test('execution commands decode string arguments and long output is explicitly truncated', async () => {
  const { transcriptRow } = await import('../client/agy/transcript.ts');
  const call = transcriptRow({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command',
    args: { CommandLine: JSON.stringify('printf "<example>"\nnpm test'), toolSummary: 'Run checks', Cwd: 'private' } }] }, 0);
  assert.equal(call.calls[0].command, 'printf "<example>"\nnpm test');
  assert.doesNotMatch(JSON.stringify(call), /private/);
  const result = transcriptRow({ type: 'GENERIC', content: 'Created At: 2026-12-02T09:11:03Z\nCommand exited with code 1.\n' + 'x'.repeat(64000) }, 1);
  assert.equal(result.exitCode, 1);
  assert.ok(result.output.length < 33000);
  assert.match(result.output, /内容已截短/);
});

test('syntax highlighter escapes HTML safely and emits token spans without inline styles', async () => {
  const { highlightCode, normalizeLang } = await import('../frontend/renderers/agy-highlight.ts');
  assert.equal(normalizeLang('PostgreSQL'), 'sql');
  assert.equal(normalizeLang('TypeScript'), 'ts');
  const sql = highlightCode("SELECT path FROM request_logs WHERE path LIKE '%<script>%' -- note", 'sql');
  assert.match(sql, /<span class="tok-keyword">SELECT<\/span>/);
  assert.match(sql, /<span class="tok-string">.*&lt;script&gt;.*<\/span>/);
  assert.match(sql, /<span class="tok-comment">-- note<\/span>/);
  assert.doesNotMatch(sql, /<script>|style=/);
  const longText = 'const x = 1;\n'.repeat(4000);
  assert.doesNotMatch(highlightCode(longText, 'js'), /<span/);
});
