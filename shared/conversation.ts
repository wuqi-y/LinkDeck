export interface PlanItem { title: string; status: string }
export interface AskQuestionOption { id: string; text: string }
export interface AskQuestionEntry {
  question: string;
  options: AskQuestionOption[];
  isMultiSelect?: boolean;
  selectedOptionIds?: string[];
  writeInResponse?: string;
  skipped?: boolean;
}
export interface DisplayCall {
  name: string;
  title: string;
  command?: string;
  path?: string;
  plan?: PlanItem[];
  focus?: string;
  questions?: AskQuestionEntry[];
  index?: number;
}
export interface Timing {
  index?: number;
  at?: number;
  started?: number;
  end?: number;
  state?: string;
  background?: boolean;
}
export interface ConversationRow extends Timing {
  offset: number | string;
  role: string;
  text?: string;
  images?: string[];
  title?: string;
  output?: string;
  hidden?: boolean;
  calls?: DisplayCall[];
  call?: DisplayCall;
  plan?: PlanItem[];
  focus?: string;
  questions?: AskQuestionEntry[];
  waitingInteraction?: boolean;
  file?: string;
  added?: number;
  removed?: number;
  exitCode?: number;
  truncated?: boolean;
}
export interface Activity extends Timing { index: number; row?: ConversationRow; truncated?: boolean }
export interface LiveSnapshot { start: number; end: number; rows: ConversationRow[]; truncated?: boolean }
export interface ConversationPage {
  unchanged?: boolean;
  messages?: ConversationRow[];
  before?: number | null;
  end?: number;
  version?: string;
  runStatus?: string;
  live?: LiveSnapshot;
  timingError?: string;
}
export interface QueuedMessage { id: string; text: string; delivery?: string }
export interface ModelOption {
  id: string; family: string; variant: string; tag: string;
  /** Planner name for variants shown under the Orchestrator menu. */
  planner?: string;
  preferred?: boolean;
}
export interface ModelOptions { models: ModelOption[]; selected: string }
