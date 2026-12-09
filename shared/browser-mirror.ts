import { browserAction, type BrowserAction } from './browser.ts';
import { requireId, requireString } from './protocol.ts';

export type MirrorAction = BrowserAction
  | { op: 'clipboard'; kind: 'read' }
  | { op: 'clipboard'; kind: 'cut'; selectionId: string }
  | { op: 'form'; nodeId: number; kind: 'select'; indices: number[] }
  | { op: 'form'; nodeId: number; kind: 'input'; value: string };

export function mirrorAction(input: unknown): MirrorAction {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('页面操作无效');
  const value = input as Record<string, unknown>;
  if (value.op === 'clipboard') {
    if (value.kind === 'read') return { op: 'clipboard', kind: 'read' };
    if (value.kind === 'cut') return { op: 'clipboard', kind: 'cut', selectionId: requireId(value.selectionId, '源选区') };
    throw new Error('剪贴板操作无效');
  }
  if (value.op !== 'form') return browserAction(input);
  const nodeId = mirrorSequence(value.nodeId);
  if (value.kind === 'input') return { op: 'form', nodeId, kind: 'input', value: requireString(value.value, '控件值', 128, 0) };
  if (value.kind !== 'select' || !Array.isArray(value.indices) || value.indices.length > 1024) throw new Error('选项操作无效');
  const indices = value.indices.map(index => mirrorSequence(index, true));
  if (new Set(indices).size !== indices.length) throw new Error('选项重复');
  return { op: 'form', nodeId, kind: 'select', indices };
}

export interface MirrorInput {
  documentId: string;
  sequence: number;
  action: MirrorAction;
  nodeId?: number;
  offsetX?: number;
  offsetY?: number;
}
export function mirrorSequence(input: unknown, allowZero = false) {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < (allowZero ? 0 : 1)) throw new Error('镜像序号无效');
  return input;
}
export function mirrorInput(input: unknown): MirrorInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('页面操作无效');
  const value = input as Record<string, unknown>;
  const action = mirrorAction(value.action);
  // Creating unrelated tabs is not a capability of a selected-page mirror grant.
  if (action.op === 'create' || action.op === 'close') throw new Error('镜像会话不能创建或关闭标签页');
  const result: MirrorInput = { documentId: requireId(value.documentId), sequence: mirrorSequence(value.sequence), action };
  if (value.nodeId !== undefined) result.nodeId = mirrorSequence(value.nodeId);
  for (const name of ['offsetX', 'offsetY'] as const) {
    if (value[name] === undefined) continue;
    const offset = value[name];
    if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0 || offset > 1) throw new Error('节点内坐标无效');
    result[name] = offset;
  }
  return result;
}
