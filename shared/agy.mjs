import { requireId, requireString, validateInput } from './protocol.mjs';
import { MAX_PREVIEW_BYTES } from './file-types.mjs';

export const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function agyCatalog(value) {
  if (!Array.isArray(value) || value.length > 512) throw new Error('Antigravity 目录过大');
  const seen = new Set();
  return value.map(item => {
    const id = requireId(item.id);
    if (seen.has(id) || !['chat', 'project', 'plugin'].includes(item.kind) || typeof item.writable !== 'boolean') throw new Error('Antigravity 会话格式无效');
    seen.add(id);
    return { id, kind: item.kind, project: requireString(item.project, '项目', 200),
      title: requireString(item.title, '标题', 256), writable: item.writable,
      ...(item.projectId != null && { projectId: requireString(item.projectId, '项目 ID', 160) }),
      ...(item.kind === 'chat' && typeof item.runStatus === 'string' && { runStatus: requireString(item.runStatus, '执行状态', 80) }),
      ...(Number.isSafeInteger(item.updatedAt) && { updatedAt: item.updatedAt }) };
  });
}

export function checkAgyCall(item, op, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数无效');
  if (['chat', 'project'].includes(item.kind) && op === 'file') {
    requireString(args.path, '文件路径', 8192);
    if (/[\0\r\n]/.test(args.path) || (args.view !== undefined && !['file', 'diff', 'preview'].includes(args.view))) throw new Error('文件查看参数无效');
    if (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > MAX_PREVIEW_BYTES || args.view !== 'preview')) throw new Error('文件分块参数无效');
    if (args.version !== undefined && (args.view !== 'preview' || typeof args.version !== 'string' || !/^[a-f\d]{64}$/.test(args.version))) throw new Error('文件版本无效');
    if (args.offset > 0 && args.version === undefined) throw new Error('文件版本无效');
    return false;
  }
  if (['chat', 'project'].includes(item.kind) && op === 'usage') {
    if (args.refresh !== undefined && typeof args.refresh !== 'boolean') throw new Error('用量刷新参数无效');
    return false;
  }
  if (item.kind === 'chat' && op === 'history') {
    if (args.before != null && (!Number.isSafeInteger(args.before) || args.before < 1)) throw new Error('历史游标无效');
    if (args.version != null) requireString(args.version, '历史版本', 100);
    return false;
  }
  if (['chat', 'project'].includes(item.kind) && item.writable && op === 'models') return false;
  if (item.kind === 'chat' && op === 'stop') {
    if (!item.writable) throw new Error('当前入口无法停止任务');
    return true;
  }
  if (item.kind === 'chat' && op === 'dequeue') {
    if (!item.writable) throw new Error('当前入口无法调整排队消息');
    requireString(args.messageId, '排队消息', 80);
    return true;
  }
  if (item.kind === 'chat' && op === 'queue') return false;
  if ((item.kind === 'chat' && op === 'message') || (item.kind === 'project' && op === 'create')) {
    if (args.model !== undefined) requireId(args.model, '模型');
    // Official composer: follow-ups queue until the turn ends, or interrupt and run now.
    if (item.kind === 'chat' && args.delivery !== undefined && !['queue', 'now'].includes(args.delivery)) throw new Error('投递方式无效');
    if (item.kind === 'project' && args.delivery !== undefined) throw new Error('投递方式无效');
    validateInput(args.text);
    if (!item.writable || !args.text.trim() || args.text.includes('\0')) throw new Error('当前入口无法投递消息');
    return true;
  }
  if (item.kind === 'plugin') {
    if (op === 'tool') {
      requireString(args.name, '工具名', 256);
      if (args.arguments !== undefined && (!args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments))) throw new Error('工具参数无效');
    }
    // A plugin may embed private bootstrap data in its HTML. The same lease covers every panel request.
    if (item.writable && ['tool', 'launch', 'panel', 'tools'].includes(op)) return true;
  }
  throw new Error('不支持的 Antigravity 操作');
}
