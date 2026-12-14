import type { ModelConfig, NativeInput, SidecarAttachment, SidecarCall, TrajectoryStep } from '../types.ts';
import { errorCode, errorMessage } from '../../../shared/errors.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAgyCall, UUID } from '../../../shared/agy.ts';
import { requireString, validateInput } from '../../../shared/protocol.ts';
import { queuedFromFrame } from './queue.ts';
import { activitySnapshot } from '../trajectory.ts';
import { cascadeMedia, checkAttachments, type Media } from './media.ts';
import { activeModel, available, hasOrchestrator, isOrchestrator, modelCatalog, modelRoles, ORCHESTRATOR_PREFIX, type ModelChoice } from './models.ts';

const conversations = 'product.v1.ConversationService/';
const languageServer = 'exa.language_server_pb.LanguageServerService/';

async function service(method: string, body: unknown, env: NodeJS.ProcessEnv, request: typeof fetch, timeout: number | AbortSignal = 20_000, stream = false) {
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
    method: 'POST', redirect: 'error', signal: typeof timeout === 'number' ? AbortSignal.timeout(timeout) : timeout,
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

async function orchestratorRoles(config: ModelConfig, env: NodeJS.ProcessEnv, request: typeof fetch) {
  if (!config.groupedModels || !hasOrchestrator(config)) return;
  const response = await service(languageServer + 'GetMendelFlags', {}, env, request, 5_000);
  const { experimentConfig } = await response.json();
  return modelRoles(experimentConfig?.experiments ?? []);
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
  const [roles, input] = await Promise.all([orchestratorRoles(config, env, request), previousInput(chat, env, request)]);
  const catalog = modelCatalog(config, roles);
  if (!catalog.models.length) throw new Error('本机账户没有可选模型');
  let selected = config.defaultOverrideModelConfig?.modelOrAlias;
  if (env.ANTIGRAVITY_APP_DATA_DIR) {
    try {
      const state = await readFile(join(env.ANTIGRAVITY_APP_DATA_DIR, 'antigravity_state.pbtxt'), 'utf8');
      const model = state.match(/^last_selected_agent_model:\s*(\w+)/m)?.[1];
      if (model) selected = { model };
    } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  const planner = input?.userConfig?.plannerConfig;
  const last = planner?.planModel ? { model: planner.planModel } : planner?.requestedModel;
  // An unavailable conversation model requires an explicit choice in the composer.
  const current = last ? activeModel(catalog, last, input)
    : activeModel(catalog, selected) || activeModel(catalog, config.defaultOverrideModelConfig?.modelOrAlias);
  return { models: catalog.models, selected: current };
}

async function selectedModel(id: string | undefined, env: NodeJS.ProcessEnv, request: typeof fetch): Promise<ModelChoice | undefined> {
  if (id === undefined) return;
  const config = await modelConfig(env, request);
  const model = id.startsWith(ORCHESTRATOR_PREFIX)
    ? modelCatalog(config, await orchestratorRoles(config, env, request)).items.get(id)?.choice
    : available(config).find(m => m.modelId === id);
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

function prepareMedia(attachments: SidecarAttachment[], env: NodeJS.ProcessEnv, request: typeof fetch) {
  // One deadline covers all attachments so staging cannot outlast the IPC request.
  const signal = AbortSignal.timeout(60_000);
  return cascadeMedia(attachments, async media => {
    const response = await service(languageServer + 'SaveMediaAsArtifact', { media }, env, request, signal);
    const { uri } = await response.json();
    return typeof uri === 'string' ? uri : '';
  });
}

function validateSubmission(op: 'create' | 'message', { text, model, delivery, attachments }: SidecarCall) {
  const files = checkAttachments(attachments);
  // The host already verified upload references. Only use a placeholder for policy validation.
  let prompt = text;
  if (files.length && typeof text === 'string' && !text.trim()) {
    if (text) validateInput(text);
    prompt = '附件';
  }
  checkAgyCall({ kind: op === 'create' ? 'project' : 'chat', writable: true }, op,
    { text: prompt, model, delivery });
  return files;
}

async function deliverTurn(id: string, { text, delivery }: SidecarCall, media: Media[], choice: ModelChoice | undefined,
  input: NativeInput | undefined, env: NodeJS.ProcessEnv, request: typeof fetch) {
  // WHEN_IDLE queues until the current turn ends; NEXT_INVOCATION interrupts and runs now.
  const body = {
    cascadeId: id, items: text?.trim() ? [{ text }] : [], clientMessageId: randomUUID(), ...(media.length && { media }),
    ...(delivery && { deliveryStrategy: delivery === 'now' ? 'MESSAGE_DELIVERY_STRATEGY_NEXT_INVOCATION' : 'MESSAGE_DELIVERY_STRATEGY_WHEN_IDLE' }),
  };
  // Preserve this conversation's agent and execution settings when changing its model.
  let cascadeConfig = input?.userConfig;
  let customAgentSpec = input?.userAgentSpec;
  if (choice) {
    const planner = { ...cascadeConfig?.plannerConfig };
    delete planner.requestedModel;
    delete planner.planModel;
    delete planner.modelName;
    const { orchestrator } = choice;
    const { model } = (orchestrator?.planner ?? choice).modelOrAlias;
    const previousExecutor = planner.planExecuteConfig?.executionModel;
    const executionModel = previousExecutor && orchestrator?.executors.has(previousExecutor) ? previousExecutor : orchestrator?.defaultExecutor;
    if (executionModel && executionModel !== model) planner.planExecuteConfig = { executionModel };
    else if (orchestrator || !isOrchestrator(choice)) delete planner.planExecuteConfig;
    const builtin = customAgentSpec?.builtinAgent;
    // Toggle the default Hub agent without replacing a conversation's custom agent.
    const usePlanExecute = Boolean(planner.planExecuteConfig?.executionModel);
    if ((!customAgentSpec || builtin?.defaultAgent) && usePlanExecute !== Boolean(builtin?.defaultAgent?.planExecute)) {
      customAgentSpec = { ...customAgentSpec, builtinAgent: { ...builtin, defaultAgent: {
        isInteractive: true, surface: 'AGENT_SURFACE_HUB', ...builtin?.defaultAgent, planExecute: usePlanExecute,
      } } };
    }
    cascadeConfig = { ...cascadeConfig, plannerConfig: { ...planner, ...(model ? { planModel: model } : { requestedModel: choice.modelOrAlias }) } };
  }
  const response = await service(languageServer + 'SendUserCascadeMessage', { ...body, cascadeConfig, customAgentSpec }, env, request);
  await response.body?.cancel();
}

export async function sendMessage(message: SidecarCall, env = process.env, request = fetch) {
  const attachments = validateSubmission('message', message);
  const { id, model, lastInput } = message;
  if (!id || !UUID.test(id)) throw new Error('会话 ID 无效');
  const [choice, input] = await Promise.all([
    selectedModel(model, env, request), previousInput({ id, lastInput }, env, request),
  ]);
  const media = await prepareMedia(attachments, env, request);
  await deliverTurn(id, message, media, choice, input, env, request);
  return { id };
}

export async function forkConversation({ id, projectId, stepIndex }: SidecarCall, env = process.env, request = fetch) {
  if (!id || !UUID.test(id) || !projectId) throw new Error('分叉来源会话无效');
  if (typeof stepIndex !== 'number' || !Number.isSafeInteger(stepIndex) || stepIndex < 0 || stepIndex > 0x7fffffff) {
    throw new Error('分叉回复步骤无效');
  }
  const source = await service(languageServer + 'GetConversationMetadata', { conversationId: id }, env, request, 5000);
  const { metadata } = await source.json();
  if (metadata?.projectId !== projectId) throw new Error('会话已移出共享项目');
  // The transcript's step_index is the native trajectory position, even on older pages.
  const response = await service(languageServer + 'ForkConversation', {
    sourceCascadeId: id, forkAtStepIndex: stepIndex, targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE',
    sourceWorkspaceUris: metadata.workspaceUris,
  }, env, request);
  const { newCascadeId, newProjectId, forkedAtStepIndex } = await response.json();
  if (typeof newCascadeId !== 'string' || !UUID.test(newCascadeId) || newCascadeId === id) {
    throw new Error('未确认分叉会话 ID，请在 Antigravity 中查看结果');
  }
  if ((newProjectId && newProjectId !== projectId) || (forkedAtStepIndex != null && Number(forkedAtStepIndex) !== stepIndex)) {
    throw new Error('分叉结果与所选项目或回复不一致，请在 Antigravity 中查看新会话 ' + newCascadeId);
  }
  return { id: newCascadeId };
}

export async function createConversation(message: SidecarCall, env = process.env, request = fetch) {
  const projectId = requireString(message.projectId, '项目 ID', 160);
  const attachments = validateSubmission('create', message);
  const { text, model } = message;
  const choice = await selectedModel(model, env, request);
  if (attachments.length || choice?.orchestrator) {
    // The desktop composer can set a planner and executor on the first turn of a new cascade.
    const media = await prepareMedia(attachments, env, request);
    const id = randomUUID();
    const response = await service(languageServer + 'StartCascade', {
      cascadeId: id,
      source: 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT',
      projectEnvConfig: { projectId, defaultProjectEnvironment: {} },
      requestedModel: choice?.modelOrAlias.model,
    }, env, request);
    const { cascadeId } = await response.json();
    if (cascadeId !== id) throw new Error('未确认新会话 ID，请在 Antigravity 中查看结果');
    try {
      const response = await service(languageServer + 'GetConversationMetadata', { conversationId: id }, env, request, 5_000);
      const { metadata } = await response.json();
      if (metadata?.projectId !== projectId) throw new Error('未确认新会话所属项目');
      const now = new Date().toISOString();
      // Register the conversation in the native catalog before the first turn updates its summary.
      const summary = await service(languageServer + 'JetboxWriteSummary', { cascadeId: id, summary: {
        summary: (text?.trim() || attachments[0]?.name || '').slice(0, 256), createdTime: now, lastUserInputTime: now,
        trajectoryMetadata: { projectId, environmentId: metadata.environmentId, workspaceUris: metadata.workspaceUris },
      } }, env, request, 5_000);
      await summary.body?.cancel();
      await deliverTurn(id, message, media, choice, undefined, env, request);
    } catch (error) {
      throw new Error(`新会话 ${id} 已创建，首条消息未获确认，请先在 Antigravity 中核对：${errorMessage(error)}`, { cause: error });
    }
    return { id };
  }
  const response = await service(conversations + 'CreateConversation', { projectId, model: choice?.modelId, prompt: [{ text }] }, env, request);
  const { conversation } = await response.json();
  if (!UUID.test(conversation?.id) || conversation.metadata?.projectId !== projectId) {
    throw new Error('未确认新会话所属项目，请在本机查看结果');
  }
  return { id: conversation.id };
}
