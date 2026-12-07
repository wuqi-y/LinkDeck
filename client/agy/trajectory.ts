import type { Activity, ConversationRow, DisplayCall } from '../../shared/conversation.ts';
import type { RenderInfo, ToolCall, TrajectoryStep } from './types.ts';
import { argument, displayCall, excerpt, parseAskQuestions, parsePlan } from './transcript.ts';
import { MAX_FRAME_BYTES } from '../../shared/protocol.ts';
import { fileURLToPath } from 'node:url';

const ACTIVITY_BYTES = MAX_FRAME_BYTES / 2 - 1024;

function localPath(value: unknown) {
  if (typeof value !== 'string') return '';
  if (!value.startsWith('file://')) return value;
  // fileURLToPath decodes the path and keeps a Windows drive letter (file:///C:/x is C:\x).
  try { return fileURLToPath(value); }
  catch { return value; }
}

function toolArguments(tool: ToolCall | undefined): Record<string, unknown> {
  if (!tool?.argumentsJson) return {};
  // Tool JSON is incomplete while the model is generating it. Wait for a valid
  // object instead of exposing the raw argument buffer as conversation text.
  try {
    const args = JSON.parse(tool.argumentsJson);
    return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  } catch (error) { if (error instanceof SyntaxError) return {}; throw error; }
}

function markdownPlan(markdown: unknown) {
  if (typeof markdown !== 'string') return;
  const statuses: Record<string, string> = { ' ': 'pending', '>': 'in_progress', x: 'done', X: 'done', '-': 'skipped', '!': 'failed' };
  const items = [...markdown.matchAll(/^\s*[-*]\s+\[([ >xX\-!])\]\s+(.+?)\s*$/gm)]
    .map(([, marker, title]) => ({ title, status: statuses[marker] }));
  return parsePlan(items);
}

function renderedTitle(rendered: RenderInfo | undefined) {
  const parts = (rendered?.titleParts || []).map(part => {
    if (typeof part.text === 'string') return part.text;
    const file = part.file || part.fileDiff;
    if (file?.uri) return localPath(file.uri).split(/[\\/]/).pop();
    return typeof part.agent?.title === 'string' ? part.agent.title : '';
  }).filter(Boolean);
  return [rendered?.titlePrefix, parts.join(' ') || rendered?.title].filter(value => typeof value === 'string' && value).join(' ');
}

function toolResult(step: TrajectoryStep, base: Omit<ConversationRow, 'role'>): ConversationRow | undefined {
  const builtin = step.runCommand ? 'run_command' : step.viewFile ? 'read_file' : step.codeAction ? 'edit_file' : (step.askQuestion || step.requestedInteraction?.askQuestion) ? 'ask_question' : '';
  const tool = step.metadata?.toolCall || step.mcpTool?.toolCall || (builtin ? { name: builtin } : undefined);
  if (!tool?.name) return;
  const args = toolArguments(tool);
  const call: DisplayCall = { ...displayCall(tool, args), index: base.index };
  const completed = !base.state || ['DONE', 'CLEARED', 'UNSPECIFIED'] .includes(base.state || '');
  const rendered = step.generic?.result?.stepRenderInfo || step.mcpTool?.renderInfo;
  const blocks = rendered?.contentBlocks || [];
  // Protojson flattens the content oneof. Read only the official display blocks,
  // never serialize arbitrary tool results/configuration into the browser.
  const blockText = blocks.flatMap(block => typeof block.markdown === 'string' ? [block.markdown]
    : typeof block.terminal?.output === 'string' ? [block.terminal.output] : []).join('\n\n');
  const output = blockText || rendered?.markdown || step.generic?.result?.result || step.mcpTool?.resultString || step.mcpTool?.progressMessage;
  const row: ConversationRow = { ...base, role: 'result', call };
  if (rendered?.hidden) row.hidden = true;
  const action = argument(step.generic?.args, 'toolAction') || argument(args, 'toolAction') || step.metadata?.toolAction;
  const summary = step.metadata?.toolSummary || argument(args, 'toolSummary');
  const active = ['RUNNING', 'GENERATING', 'WAITING'] .includes(base.state || '');
  call.title = excerpt(renderedTitle(rendered) || (active ? action || summary : summary || action) || call.title, 220);
  if (!rendered?.hidden && typeof output === 'string') row.output = excerpt(output, 32768);
  const terminal = blocks.find(block => block.terminal)?.terminal;
  if (!rendered?.hidden && terminal) {
    if (typeof terminal.command === 'string') call.command = excerpt(terminal.command, 16384);
    if (Number.isInteger(terminal.exitCode)) row.exitCode = terminal.exitCode;
  }
  if (call.name === 'update_steps' && completed && !step.error) {
    row.plan = markdownPlan(rendered?.markdown) || parsePlan(step.generic?.args?.steps) || call.plan;
  }
  if (call.name === 'update_focus' && completed && !step.error) {
    row.focus = excerpt(rendered?.title || argument(step.generic?.args, 'focus') || call.focus || '', 1000);
  }
  const questions = parseAskQuestions(step.requestedInteraction?.askQuestion?.questions ?? step.askQuestion?.questions ?? args.questions) || call.questions;
  if (call.name === 'ask_question' && questions?.length) {
    row.questions = questions;
    call.questions = questions;
    call.title = `${questions.length} 个问题`;
    if (base.state === 'WAITING' || (Boolean(step.requestedInteraction?.askQuestion) && !completed)) {
      row.waitingInteraction = true;
    }
  }
  if (step.runCommand) {
    const command = step.runCommand;
    if (command.commandLine) call.command = excerpt(command.commandLine, 16384);
    if (typeof command.combinedOutput?.full === 'string') row.output = excerpt(command.combinedOutput.full, 32768);
    if (Number.isInteger(command.exitCode)) row.exitCode = command.exitCode;
  }
  if (step.viewFile) {
    call.path = excerpt(localPath(step.viewFile.absolutePathUri), 4096);
    if (typeof step.viewFile.content === 'string') row.output = excerpt(step.viewFile.content, 32768);
  }
  if (step.codeAction) {
    const action = step.codeAction, edit = action.actionResult?.edit;
    const path = localPath(edit?.absoluteUri || action.actionSpec?.createFile?.path);
    if (path) {
      row.file = call.path = excerpt(path, 4096);
      row.added = Math.max(0, Number(action.diffStats?.additions) || 0);
      row.removed = Math.max(0, Number(action.diffStats?.deletions) || 0);
    }
    if (typeof edit?.diff === 'string') row.output = excerpt(edit.diff, 32768);
    else if (typeof edit?.diff === 'object' && Array.isArray(edit.diff.unifiedDiff?.lines)) {
      const prefix: Record<string, string> = { UNIFIED_DIFF_LINE_TYPE_INSERT: '+', UNIFIED_DIFF_LINE_TYPE_DELETE: '-' };
      row.output = excerpt(edit.diff.unifiedDiff.lines.map(line => (prefix[line.type || ''] || ' ') + (line.text || '')).join('\n'), 32768);
    }
  }
  if (call.title === call.name && call.path) call.title = excerpt(call.path.split(/[\\/]/).pop()!, 220);
  const error = step.error?.userErrorMessage || step.error?.shortError;
  if (!rendered?.hidden && typeof error === 'string') row.output = excerpt([row.output, error].filter(Boolean).join('\n\n'), 32768);
  // A proposed plan/focus is not confirmed until the corresponding tool succeeds.
  delete call.plan;
  delete call.focus;
  return row;
}

// The runtime has in-progress text which transcript.jsonl only gets after a step
// finishes. Project only explicit UI fields; raw thinking/config stay on the host.
export function trajectoryActivity(step: TrajectoryStep, index: number): Activity {
  const meta = step.metadata || {};
  const timing = { index, at: Date.parse(meta.createdAt || '') || undefined,
    started: Date.parse(meta.startedAt || '') || undefined, end: Date.parse(meta.completedAt || '') || undefined,
    state: step.error ? 'ERROR' : step.status?.replace('CORTEX_STEP_STATUS_', ''),
    ...(step.taskDetails?.id && { background: true }) };
  const base = { offset: 'live-' + index, ...timing };
  let row = toolResult(step, base);
  if (step.userInput) {
    const text = (step.userInput.items || []).map(item => typeof item.text === 'string' ? item.text : '').join('');
    if (text.trim()) row = { ...base, role: '你', text: excerpt(text) };
  } else if (step.plannerResponse) {
    const response = step.plannerResponse;
    const text = typeof response.response === 'string' ? response.response : '';
    const calls = (response.toolCalls || []).slice(0, 32).map((tool, i) => {
      const call = { ...displayCall(tool, toolArguments(tool)), index: index + 1 + i };
      delete call.plan;
      delete call.focus;
      return call;
    });
    if (text || calls.length) row = { ...base, role: 'agy', text: excerpt(text), calls,
      ...((response.toolCalls?.length || 0) > calls.length && { truncated: true }) };
  } else if (step.systemMessage?.renderInfo?.markdown && !step.systemMessage.renderInfo.hidden) {
    const info = step.systemMessage.renderInfo;
    row = { ...base, role: 'system', title: excerpt(info.title || '通知', 220), text: excerpt(info.markdown || '', 4096) };
  }
  return { ...timing, ...(row && { row }) };
}

function boundEntry(entry: Activity) {
  const bytes = () => Buffer.byteLength(JSON.stringify(entry));
  for (let limit = 8192; bytes() > ACTIVITY_BYTES && limit >= 128; limit /= 2) {
    const row = entry.row;
    if (!row) throw new Error('实时步骤元数据过大');
    entry.truncated = row.truncated = true;
    for (const key of (['text', 'output', 'title', 'focus'] as const)) if (typeof row[key] === 'string') row[key] = excerpt(row[key], limit);
    for (const call of [...(row.calls || []), ...(row.call ? [row.call] : [])]) {
      for (const key of (['command', 'path', 'title'] as const)) if (typeof call[key] === 'string') call[key] = excerpt(call[key], limit);
    }
    for (const item of row.plan || []) item.title = excerpt(item.title, limit);
    for (const q of row.questions || []) q.question = excerpt(q.question, limit);
    for (const q of row.call?.questions || []) q.question = excerpt(q.question, limit);
  }
  if (bytes() > ACTIVITY_BYTES) throw new Error('单条实时消息超过传输上限');
  return bytes();
}

// Reserve half the relay frame for the saved history page and envelope. When a
// tool emits a large log, keep the newest visible steps and tell the UI explicitly.
export function activitySnapshot(steps: TrajectoryStep[], start: number) {
  const first = Math.max(0, steps.length - 160);
  const entries = steps.slice(first).map((step, i) => trajectoryActivity(step, start + first + i));
  let size = 2, keep = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    const bytes = boundEntry(entries[i]);
    if (size + bytes + 1 > ACTIVITY_BYTES) break;
    size += bytes + 1;
    keep = i;
  }
  const result = entries.slice(keep);
  if (result.length && (first || keep || result.some(entry => entry.row?.truncated))) result[0].truncated = true;
  return result;
}
