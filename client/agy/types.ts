import type { AskQuestionEntry } from '../../shared/conversation.ts';
/** Native Antigravity records. Only the display projection crosses the relay. */
export interface ToolCall { name?: string; args?: Record<string, unknown>; argumentsJson?: string }
export interface TranscriptRecord {
  type?: string; content?: string; step_index?: number; created_at?: string; status?: string;
  tool_calls?: ToolCall[];
  media?: { mime_type?: string; uri?: string }[];
}
export interface RenderInfo {
  title?: string; titlePrefix?: string; markdown?: string; hidden?: boolean;
  titleParts?: { text?: string; file?: { uri?: string }; fileDiff?: { uri?: string }; agent?: { title?: string } }[];
  contentBlocks?: { markdown?: string; terminal?: { output?: string; command?: string; exitCode?: number } }[];
}
export interface TrajectoryStep {
  status?: string;
  error?: { userErrorMessage?: string; shortError?: string };
  metadata?: { toolCall?: ToolCall; toolAction?: string; toolSummary?: string; createdAt?: string; startedAt?: string; completedAt?: string };
  taskDetails?: { id?: string };
  generic?: { args?: Record<string, unknown>; result?: { stepRenderInfo?: RenderInfo; result?: string } };
  mcpTool?: { toolCall?: ToolCall; renderInfo?: RenderInfo; resultString?: string; progressMessage?: string };
  runCommand?: { commandLine?: string; combinedOutput?: { full?: string }; exitCode?: number };
  viewFile?: { absolutePathUri?: string; content?: string };
  codeAction?: {
    actionResult?: { edit?: { absoluteUri?: string; diff?: string | { unifiedDiff?: { lines?: { type?: string; text?: string }[] } } } };
    actionSpec?: { createFile?: { path?: string } }; diffStats?: { additions?: number; deletions?: number };
  };
  userInput?: { items?: { text?: string }[] };
  plannerResponse?: { response?: string; toolCalls?: ToolCall[] };
  systemMessage?: { renderInfo?: RenderInfo };
  askQuestion?: { questions?: AskQuestionEntry[] };
  requestedInteraction?: { askQuestion?: { questions?: AskQuestionEntry[] } };
}
export interface ConversationSummary {
  id: string; projectId: string; title: string; modified: string;
  runStatus?: string; stepCount?: number; lastInput?: number;
}
export interface ModelReference { model?: string; alias?: string }
export interface NativeModel { modelId: string; disabled?: boolean; modelOrAlias: ModelReference; label?: string; tagTitle?: string }
export interface ModelConfig {
  errorMessage?: string; clientModelConfigs?: NativeModel[]; defaultOverrideModelConfig?: { modelOrAlias?: ModelReference };
  groupedModels?: Record<string, { displayName: string; supportedThinkingLevels?: { thinkingSuffix: string; thinkingDisplayName: string }[] }>;
}
export interface UserConfig {
  plannerConfig?: { planModel?: string; requestedModel?: ModelReference; modelName?: string; planExecuteConfig?: { executionModel?: string }; [key: string]: unknown };
  [key: string]: unknown;
}
export interface NativeInput {
  userConfig?: UserConfig;
  userAgentSpec?: { builtinAgent?: { defaultAgent?: { planExecute?: boolean; [key: string]: unknown }; [key: string]: unknown }; [key: string]: unknown };
}
export interface SidecarCall {
  op?: string; id?: string; start?: number; projectId?: string; text?: string; model?: string;
  lastInput?: number; delivery?: string; messageId?: string;
  stepIndex?: number; responses?: AskQuestionEntry[]; cancelled?: boolean;
  /** Host-side uploads, resolved by the Client; the phone never names a path. */
  attachments?: SidecarAttachment[];
}
export interface SidecarAttachment { path: string; name: string; mime: string; image: boolean }
export interface QuotaBucket { displayName?: string; window?: string; disabled?: boolean; remaining?: { case: string; value: number }; resetTime?: { seconds: string | number; nanos?: number } }
export interface QuotaState {
  authState?: { current?: { state?: string } }; userStatus?: { email?: string; userTier?: { name?: string } };
  modelQuotaApi?: { queries?: { all?: { status?: string; originalArgs?: unknown; fulfilledTimeStamp?: number; data?: { readFailed?: boolean; isInitialized?: boolean; groups?: { displayName?: string; buckets: QuotaBucket[] }[] } } } };
}
export interface QuotaStore { getState(): QuotaState; dispatch: (...args: unknown[]) => unknown }
export interface QuotaFiber { tag: number; return?: QuotaFiber; memoizedProps?: { value?: { store?: QuotaStore; appDataDirPathSegments?: string[] } } }
