import test from 'node:test';
import assert from 'node:assert/strict';
import { transcriptRow } from '../client/agy/transcript.ts';
import { forkConversation, respondInteraction, stepActivity } from '../client/agy/sidecar/message.ts';
import { trajectoryActivity } from '../client/agy/trajectory.ts';
import { AgyHost } from '../client/agy/host.ts';

const id = '01234567-89ab-4def-8abc-0123456789ab';
const runtime = { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:12345', ANTIGRAVITY_CSRF_TOKEN: 'fixture' };

test('AGY forks the selected native step in the source workspace and verifies the returned branch', async () => {
  const forkId = '11234567-89ab-4def-8abc-0123456789ab';
  const args = { id, projectId: 'p', stepIndex: 7 };
  const calls = [];
  const request = async (url, init) => {
    const method = url.split('/').at(-1);
    calls.push([method, JSON.parse(init.body)]);
    if (method === 'GetConversationMetadata') return Response.json({ metadata: { projectId: 'p', workspaceUris: ['file:///p'] } });
    return Response.json({ newCascadeId: forkId, newProjectId: 'p', forkedAtStepIndex: 7 });
  };
  assert.deepEqual(await forkConversation(args, runtime, request), { id: forkId });
  assert.deepEqual(calls, [['GetConversationMetadata', { conversationId: id }], ['ForkConversation', {
    sourceCascadeId: id, forkAtStepIndex: 7, targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE', sourceWorkspaceUris: ['file:///p'],
  }]]);
  await assert.rejects(forkConversation({ ...args, stepIndex: -1 }, runtime, request), /步骤/);
  await assert.rejects(forkConversation({ ...args, projectId: 'other' }, runtime, request), /共享项目/);
  assert.equal(calls.length, 3);
  await assert.rejects(forkConversation({ ...args, stepIndex: 9 }, runtime, request), /不一致/);
});

test('transcripts preserve the official task plan and focus as display data', () => {
  const plan = [{ title: 'Inspect source', status: 'done' }, { title: 'Verify behavior', status: 'in_progress' }];
  const row = transcriptRow({ type: 'PLANNER_RESPONSE', step_index: 6, tool_calls: [
    { name: 'update_steps', args: { steps: JSON.stringify(plan) } },
    { name: 'update_focus', args: { focus: 'Verify behavior' } },
  ] }, 20);
  assert.deepEqual(row.calls[0].plan, plan);
  assert.equal(row.calls[1].focus, 'Verify behavior');
});

test('live tool results retain stable calls and official completed plan/focus rendering', () => {
  const plan = [{ title: 'Inspect source', status: 'done' }, { title: 'Verify behavior', status: 'in_progress' }];
  const result = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'update_steps', argumentsJson: JSON.stringify({ steps: plan, private: 'secret' }) } },
    generic: { args: { steps: JSON.stringify(plan) }, result: { stepRenderInfo: { hidden: true, markdown: '- [x] Inspect source\n- [>] Verify behavior' } } },
  }, 9).row;
  assert.equal(result?.role, 'result');
  assert.equal(result.call.index, 9);
  assert.deepEqual(result.plan, plan);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  const pending = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_RUNNING',
    metadata: { toolCall: { name: 'update_steps', argumentsJson: JSON.stringify({ steps: plan }) } },
  }, 9).row;
  assert.equal(pending.plan, undefined);
  assert.equal(pending.call.plan, undefined);
  const focus = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'update_focus', argumentsJson: '{"focus":"Verify behavior"}' } },
    generic: { args: { focus: 'Verify behavior' }, result: { stepRenderInfo: { title: 'Verify behavior', hidden: true } } },
  }, 10).row;
  assert.equal(focus.focus, 'Verify behavior');
});

test('live activity publishes growing response text before the transcript is written', async () => {
  let response = 'Inspecting';
  const request = async (url, options) => {
    assert.ok(url.endsWith('/GetCascadeTrajectorySteps'));
    assert.equal(JSON.parse(options.body).trajectoryVerbosity, 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI');
    return Response.json({ steps: [{ status: 'CORTEX_STEP_STATUS_GENERATING',
      metadata: { createdAt: '2026-12-03T00:00:00Z' },
      plannerResponse: { response, thinking: 'private-reasoning', rawThinking: 'private-reasoning', toolCalls: [] },
    }] });
  };
  const first = await stepActivity({ id, start: 7 }, runtime, request);
  assert.equal(first[0].row?.text, 'Inspecting');
  assert.equal(first[0].row.index, 7);
  assert.equal(first[0].row.state, 'GENERATING');
  response = 'Inspecting the official source';
  const second = await stepActivity({ id, start: 7 }, runtime, request);
  assert.equal(second[0].row.text, response);
  assert.equal(second[0].row.offset, first[0].row.offset);
  assert.doesNotMatch(JSON.stringify(second), /private-reasoning|rawThinking/);
});

test('live projection covers user messages, tool-only responses, command output and edits', () => {
  const user = trajectoryActivity({ userInput: { items: [{ text: 'Review ' }, { text: 'this file' }], userConfig: { private: 'secret' } } }, 0).row;
  assert.equal(user?.text, 'Review this file');
  assert.equal(user.role, '你');
  const planner = trajectoryActivity({ plannerResponse: { response: '', toolCalls: [
    { name: 'run_command', argumentsJson: '{"CommandLine":"npm test","toolSummary":"Run tests","Cwd":"secret"}' },
  ], thinking: 'secret' } }, 1).row;
  assert.equal(planner.calls[0].index, 2);
  assert.equal(planner.calls[0].command, 'npm test');
  const command = trajectoryActivity({ metadata: { toolCall: { name: 'run_command' } },
    status: 'CORTEX_STEP_STATUS_DONE', runCommand: { commandLine: 'npm test', exitCode: 1, combinedOutput: { full: 'A check failed' } },
  }, 2).row;
  assert.equal(command.exitCode, 1);
  assert.equal(command.call.command, 'npm test');
  assert.equal(command.output, 'A check failed');
  const edit = trajectoryActivity({ metadata: { toolCall: { name: 'write_file' } },
    codeAction: { actionResult: { edit: { absoluteUri: 'file:///tmp/example.mjs', diff: { unifiedDiff: { lines: [
      { type: 'UNIFIED_DIFF_LINE_TYPE_INSERT', text: 'new' }, { type: 'UNIFIED_DIFF_LINE_TYPE_DELETE', text: 'old' },
    ] } } } }, diffStats: { additions: 3, deletions: 2 } },
  }, 3).row;
  assert.equal(edit.file, '/tmp/example.mjs');
  assert.equal(edit.added, 3);
  assert.equal(edit.removed, 2);
  assert.equal(edit.output, '+new\n-old');
  assert.doesNotMatch(JSON.stringify([user, planner]), /secret|thinking|userConfig/);
  assert.equal(trajectoryActivity({ systemMessage: { content: 'secret' } }, 4).row, undefined);
});

test('unchanged log pages still receive live response snapshots and run status', async () => {
  const host = Object.create(AgyHost.prototype);
  const chat = { id, stepCount: 10, lastInput: 2, runStatus: 'CASCADE_RUN_STATUS_RUNNING' };
  const page = { unchanged: true };
  await host.addLiveActivity(page, chat, async (chatId, start) => {
    assert.equal(chatId, id);
    assert.equal(start, 2);
    return [trajectoryActivity({ plannerResponse: { response: 'Streaming text' }, status: 'CORTEX_STEP_STATUS_GENERATING' }, 9)];
  });
  assert.equal(page.unchanged, true);
  assert.equal(page.live.rows[0].text, 'Streaming text');
  assert.equal(page.live.start, 9);
  assert.equal(page.live.end, 10);
  assert.equal(page.runStatus, chat.runStatus);
});

test('hidden runtime results omit internal text while builtin tool details need no metadata', () => {
  const hidden = trajectoryActivity({ metadata: { toolCall: { name: 'internal_tool' } },
    generic: { result: { result: 'private internal output', stepRenderInfo: { hidden: true } } },
  }, 3).row;
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.output, undefined);
  const builtin = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_RUNNING', runCommand: { commandLine: 'npm test', combinedOutput: { full: 'Tests running' } } }, 4).row;
  assert.equal(builtin.call.name, 'run_command');
  assert.equal(builtin.output, 'Tests running');
  assert.equal(trajectoryActivity({ status: 'CORTEX_STEP_STATUS_DONE', error: {}, metadata: { toolCall: { name: 'run_command' } } }, 5).row.state, 'ERROR');
});

test('large activity snapshots keep the latest text and explicitly mark trimmed history', async () => {
  const steps = Array.from({ length: 180 }, (_, i) => ({ plannerResponse: { response: i === 179 ? 'Latest visible response' : '文'.repeat(20000) } }));
  const activity = await stepActivity({ id, start: 3 }, runtime, async () => Response.json({ steps }));
  assert.equal(activity.at(-1).row.text, 'Latest visible response');
  assert.equal(activity.at(-1).index, 182);
  assert.ok(activity[0].truncated);
  assert.ok(Buffer.byteLength(JSON.stringify(activity)) < 512 * 1024);
});

test('live tools use official display titles and structured terminal output', () => {
  const step = { status: 'CORTEX_STEP_STATUS_RUNNING', metadata: {
    toolCall: { name: 'run_command' }, toolAction: '正在检查项目', toolSummary: '项目检查',
  }, generic: { result: { stepRenderInfo: { contentBlocks: [
    { terminal: { command: 'npm test', output: 'running checks', exitCode: 1 } },
  ] } } } };
  const running = trajectoryActivity(step, 1).row;
  assert.equal(running.call.title, '正在检查项目');
  assert.equal(running.call.command, 'npm test');
  assert.equal(running.output, 'running checks');
  assert.equal(running.exitCode, 1);
  step.status = 'CORTEX_STEP_STATUS_DONE';
  step.generic.result.stepRenderInfo.titleParts = [{ text: '已检查' }, { file: { uri: 'file:///tmp/app.js' } }];
  assert.equal(trajectoryActivity(step, 1).row.call.title, '已检查 app.js');
});

test('MCP results and visible error details use the display allowlist', () => {
  const result = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_ERROR',
    error: { userErrorMessage: '连接中断', internal: 'private stack' },
    mcpTool: { toolCall: { name: 'search', argumentsJson: '{"token":"secret"}' },
      renderInfo: { title: '搜索结果', contentBlocks: [{ markdown: '已检索 3 项' }] } },
  }, 2).row;
  assert.equal(result.call.title, '搜索结果');
  assert.match(result.output, /已检索 3 项/);
  assert.match(result.output, /连接中断/);
  assert.doesNotMatch(JSON.stringify(result), /secret|private stack/);
  const focus = trajectoryActivity({ status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'update_focus' } },
    generic: { result: { stepRenderInfo: { hidden: true, title: '核对源码' } } },
  }, 3).row;
  assert.equal(focus.focus, '核对源码');
});

test('ask_question steps project waiting interaction state, parse transcript Q&A, and submit HandleCascadeUserInteraction', async () => {
  const waitingStep = trajectoryActivity({
    status: 'CORTEX_STEP_STATUS_WAITING',
    requestedInteraction: {
      askQuestion: {
        questions: [{
          question: '页面交互希望展开到什么程度？',
          options: [{ id: 'opt1', text: '仅展开折叠面板' }, { id: 'opt2', text: '全部展开' }],
          isMultiSelect: false,
        }],
      },
    },
  }, 23).row;
  assert.equal(waitingStep.waitingInteraction, true);
  assert.equal(waitingStep.call.name, 'ask_question');
  assert.equal(waitingStep.questions[0].options[0].id, 'opt1');

  const savedCall = transcriptRow({
    type: 'PLANNER_RESPONSE',
    step_index: 23,
    tool_calls: [{
      name: 'ask_question',
      args: { questions: JSON.stringify([{ question: '排版偏好？', options: ['A4 横版', '长图'], is_multi_select: false }]) },
    }],
  }, 10);
  assert.equal(savedCall.calls[0].questions[0].question, '排版偏好？');
  assert.deepEqual(savedCall.calls[0].questions[0].options.map(o => o.text), ['A4 横版', '长图']);

  const rpcCalls = [];
  const res = await respondInteraction({
    id,
    stepIndex: 23,
    responses: [{ question: '排版偏好？', options: [{ id: 'A4 横版', text: 'A4 横版' }], selectedOptionIds: ['A4 横版'] }],
  }, runtime, async (url, options) => {
    const body = JSON.parse(options.body);
    rpcCalls.push({ url, body });
    if (url.endsWith('/GetCascadeTrajectory')) return Response.json({ trajectory: { trajectoryId: 'traj-99' } });
    if (url.endsWith('/HandleCascadeUserInteraction')) return Response.json({});
    throw new Error('unexpected url ' + url);
  });
  assert.deepEqual(res, { id, answered: true });
  const submit = rpcCalls.find(c => c.url.endsWith('/HandleCascadeUserInteraction'));
  assert.equal(submit.body.cascadeId, id);
  assert.equal(submit.body.interaction.trajectoryId, 'traj-99');
  assert.equal(submit.body.interaction.stepIndex, 23);
  assert.deepEqual(submit.body.interaction.askQuestion.responses[0].selectedOptionIds, ['A4 横版']);
});
