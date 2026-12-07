import type { ModelConfig, NativeInput, SidecarCall, TrajectoryStep, UserConfig, ModelReference, NativeModel } from '../types.ts';
import { errorCode } from '../../../shared/errors.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAgyCall, UUID } from '../../../shared/agy.ts';
import { requireString } from '../../../shared/protocol.ts';
import { queuedFromFrame } from './queue.ts';
import { activitySnapshot } from '../trajectory.ts';
import { cascadeMedia, checkAttachments, type Media } from './media.ts';

const conversations = 'product.v1.ConversationService/';
const languageServer = 'exa.language_server_pb.LanguageServerService/';

async function service(method: string, body: unknown, env: NodeJS.ProcessEnv, request: typeof fetch, timeout = 20_000, stream = false) {
  const address = env.ANTIGRAVITY_LS_ADDRESS;
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(address || '') || !env.ANTIGRAVITY_CSRF_TOKEN) {
    throw new Error('Remote SSH Sessions 未连接本机 Antigravity');
  }
  let payload: string | Buffer = JSON.stringify(body);
  if (stream) {
    // Connect streaming RPCs take one enveloped message: flags byte + big-endian length.
    const json = Buffer.from(payload);
    payload = Buffer.concat([Buffer.alloc(5), json]);
    payload.writeUInt32BE(json.length, 1);
  }
  const response = await request('http://' + address + '/' + method, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': stream ? 'application/connect+json' : 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': env.ANTIGRAVITY_CSRF_TOKEN },
    body: payload as BodyInit,
  });
  if (!response.ok) throw new Error('Antigravity ' + method.split('/').pop() + ' 失败（HTTP ' + response.status + '）');
  return response;
}

export async function probeRuntime(env = process.env, request = fetch) {
  const response = await service(conversations + 'ListConversations', { pageSize: 1 }, env, request, 1500);
  await response.body?.cancel();
}

async function modelConfig(env: NodeJS.ProcessEnv, request: typeof fetch): Promise<ModelConfig> {
  const response = await service(languageServer + 'GetCascadeModelConfigData', {}, env, request, 5000);
  const config = await response.json();
  if (config.errorMessage || !config.clientModelConfigs?.length) throw new Error('本机未返回可用模型');
  return config;
}

function available(config: ModelConfig): NativeModel[] {
  return (config.clientModelConfigs || []).filter(m => !m.disabled && m.modelId && (m.modelOrAlias?.model || m.modelOrAlias?.alias));
}

async function previousInput(chat: SidecarCall, env: NodeJS.ProcessEnv, request: typeof fetch): Promise<NativeInput | undefined> {
  if (!chat.id) return;
  if (!UUID.test(chat.id)) throw new Error('会话 ID 无效');
  const response = await service(languageServer + 'GetTrajectoryTurns', {
    cascadeId: chat.id, stepIndices: [Math.max(0, chat.lastInput || 0)],
  }, env, request, 5000);
  const input = (await response.json()).turns?.[0]?.firstStep?.userInput;
  if (!input) throw new Error('未读取到原会话的用户配置，请稍后刷新重试');
  return input;
}

export async function modelOptions(env = process.env, request = fetch, chat: SidecarCall = {}) {
  const config = await modelConfig(env, request);
  let selected = config.defaultOverrideModelConfig?.modelOrAlias;
  if (env.ANTIGRAVITY_APP_DATA_DIR) {
    try {
      const state = await readFile(join(env.ANTIGRAVITY_APP_DATA_DIR, 'antigravity_state.pbtxt'), 'utf8');
      const model = state.match(/^last_selected_agent_model:\s*(\w+)/m)?.[1];
      if (model) selected = { model };
    } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  const configs = available(config);
  if (!configs.length) throw new Error('本机账户没有可选模型');
  const models = configs.map(m => {
    const label = m.label || m.modelId;
    const parts = label.match(/^(.+?)\s*\(([^()]+)\)$/);
    return { id: m.modelId, family: parts?.[1] || label, variant: parts?.[2] || '', tag: m.tagTitle || '' };
  });
  const input = await previousInput(chat, env, request);
  const planner = input?.userConfig?.plannerConfig;
  const last = planner?.planModel ? { model: planner.planModel } : planner?.requestedModel;
  const matches = (entry: NativeModel, ref: ModelReference | undefined) => Boolean(ref &&
    (ref.model ? entry.modelOrAlias.model === ref.model : ref.alias && entry.modelOrAlias.alias === ref.alias));
  // An unavailable conversation model requires an explicit choice in the composer.
  const current = last ? configs.find(m => matches(m, last))
    : configs.find(m => matches(m, selected)) || configs.find(m => matches(m, config.defaultOverrideModelConfig?.modelOrAlias));
  return { models, selected: current?.modelId || '' };
}

async function selectedModel(id: string | undefined, env: NodeJS.ProcessEnv, request: typeof fetch) {
  if (id === undefined) return;
  const model = available(await modelConfig(env, request)).find(m => m.modelId === id);
  if (!model) throw new Error('所选模型已不可用，请重新选择模型');
  return model;
}

// PROD_UI projects the same indices as transcript.jsonl, including unfinished
// response text. Only the display allowlist crosses the sidecar boundary.
export async function stepActivity({ id, start }: SidecarCall, env = process.env, request = fetch) {
  if (!id || !id || !UUID.test(id) || typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) throw new Error('执行步骤游标无效');
  const response = await service(languageServer + 'GetCascadeTrajectorySteps', {
    cascadeId: id, stepOffset: start, trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
  }, env, request, 5000);
  const { steps = [] }: { steps?: TrajectoryStep[] } = await response.json();
  return activitySnapshot(steps, start);
}

export async function queuedMessages({ id }: SidecarCall, env = process.env, request = fetch) {
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  // The desktop queue card reads the same stream; zero page bounds skip the trajectory.
  const response = await service(languageServer + 'StreamAgentStateUpdates', {
    conversationId: id, subscriberId: 'remote-ssh-' + randomUUID(),
    initialStepsPageBounds: { startIndex: 0, endIndexExclusive: 0 },
    initialGeneratorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
    initialExecutorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
    trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
  }, env, request, 10_000, true);
  // The stream stays open for live updates. Read only the first snapshot frame, then hang up.
  const reader = response.body!.getReader();
  const chunks = [];
  let size = 0, need = 5;
  try {
    while (size < need) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size >= 5 && need === 5) {
        const head = Buffer.concat(chunks);
        need = 5 + head.readUInt32BE(1);
        if (need > 32 * 1024 * 1024) throw new Error('排队状态过大');
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
  return queuedFromFrame(Buffer.concat(chunks));
}

export async function deleteQueuedMessage({ id, messageId }: SidecarCall, env = process.env, request = fetch) {
  checkAgyCall({ kind: 'chat', writable: true }, 'dequeue', { messageId });
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  // Same call the desktop queue card uses for delete, edit and send-now.
  const response = await service(languageServer + 'DeleteAgentMessage', { messageId, recipient: id }, env, request);
  await response.body?.cancel();
  return { id, removed: messageId };
}

export async function cancelCascade({ id }: SidecarCall, env = process.env, request = fetch) {
  checkAgyCall({ kind: 'chat', writable: true }, 'stop');
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  // Same call the desktop stop button makes: cancel the invocation and its background tasks.
  const response = await service(languageServer + 'CancelCascadeInvocation', {
    cascadeId: id, killBackgroundTasks: true,
  }, env, request);
  await response.body?.cancel();
  return { id, stopped: true };
}

export async function respondInteraction({ id, stepIndex, responses, cancelled }: SidecarCall, env = process.env, request = fetch) {
  checkAgyCall({ kind: 'chat', writable: true }, 'respond', { id: String(stepIndex ?? ''), stepIndex, responses, ...(cancelled !== undefined && { cancelled }) });
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  if (typeof stepIndex !== 'number' || !Number.isSafeInteger(stepIndex) || stepIndex < 0) throw new Error('交互步骤索引无效');
  if (!Array.isArray(responses)) throw new Error('交互回答列表无效');
  let trajectoryId = id;
  try {
    const traj = await service(languageServer + 'GetCascadeTrajectory', {
      cascadeId: id,
      trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
    }, env, request, 5000);
    const data = await traj.json();
    if (typeof data?.trajectory?.trajectoryId === 'string' && data.trajectory.trajectoryId) {
      trajectoryId = data.trajectory.trajectoryId;
    }
  } catch {
    // Fall back to cascadeId when trajectory metadata cannot be read separately.
  }
  const response = await service(languageServer + 'HandleCascadeUserInteraction', {
    cascadeId: id,
    interaction: {
      trajectoryId,
      stepIndex,
      askQuestion: {
        responses,
        ...(cancelled === true && { cancelled: true }),
      },
    },
  }, env, request);
  await response.body?.cancel();
  return { id, answered: true };
}

async function saveMedia(media: Omit<Media, 'uri'>, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const response = await service(languageServer + 'SaveMediaAsArtifact', { media }, env, request, 60_000);
  const { uri } = await response.json();
  return typeof uri === 'string' ? uri : '';
}

export async function sendMessage({ id, text, model, lastInput, delivery, attachments: files }: SidecarCall, env = process.env, request = fetch) {
  const attachments = checkAttachments(files);
  // An attachment-only message has no text; the policy check covers model and delivery.
  checkAgyCall({ kind: 'chat', writable: true }, 'message', { text: text === '' && attachments.length ? '附件' : text, model, delivery });
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  const [choice, input] = await Promise.all([
    selectedModel(model, env, request), previousInput({ id, lastInput }, env, request),
  ]);
  // agentapi send-message injects a SYSTEM_MESSAGE. A composer submission is a new USER_INPUT.
  // WHEN_IDLE queues until the current turn ends; NEXT_INVOCATION interrupts and runs now.
  const media = await cascadeMedia(attachments, item => saveMedia(item, env, request));
  const body: { cascadeId: string; items: { text?: string }[]; media?: Media[]; clientMessageId: string; deliveryStrategy?: string; cascadeConfig?: UserConfig; customAgentSpec?: unknown } = {
    cascadeId: id, items: text ? [{ text }] : [], clientMessageId: randomUUID(), ...(media.length && { media }),
  };
  if (delivery) body.deliveryStrategy = delivery === 'now'
    ? 'MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION'
    : 'MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE';
  // Preserve this conversation's agent and execution settings when changing its model.
  if (input?.userConfig) body.cascadeConfig = input.userConfig;
  if (input?.userAgentSpec) body.customAgentSpec = input.userAgentSpec;
  if (choice) {
    body.cascadeConfig ??= {};
    const planner = body.cascadeConfig.plannerConfig ??= {};
    delete planner.requestedModel;
    delete planner.planModel;
    delete planner.modelName;
    if (choice.modelOrAlias.model) planner.planModel = choice.modelOrAlias.model;
    else planner.requestedModel = choice.modelOrAlias;
  }
  const response = await service(languageServer + 'SendUserCascadeMessage', body, env, request);
  await response.body?.cancel();
  return { id };
}

export async function createConversation({ projectId, text, model, attachments }: SidecarCall, env = process.env, request = fetch) {
  requireString(projectId, '项目 ID', 160);
  checkAgyCall({ kind: 'project', writable: true }, 'create', { text, model });
  // CreateConversation rejects media prompts ("media prompt content is not yet supported").
  if (checkAttachments(attachments).length) throw new Error('Antigravity 新建会话暂不支持附件：请先发送文字创建会话，再在会话中附加图片或文件');
  const choice = await selectedModel(model, env, request);
  const response = await service(conversations + 'CreateConversation', { projectId, model: choice?.modelId, prompt: [{ text }] }, env, request);
  const { conversation } = await response.json();
  if (!UUID.test(conversation?.id) || conversation.metadata?.projectId !== projectId) {
    throw new Error('未确认新会话所属项目，请在本机查看结果');
  }
  return { id: conversation.id };
}
