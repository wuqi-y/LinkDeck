import { requireId, requireString, validateInput } from './protocol.ts';
import { MAX_PREVIEW_BYTES } from './file-types.ts';
import { validateAttachmentRefs, validateUploadChunk } from './attachments.ts';

export function validateAgentOperation(item: { kind: string; writable?: boolean }, op: unknown, args: Record<string, unknown> = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('参数无效');
  if (['chat', 'project'].includes(item.kind) && op === 'file') {
    const path = requireString(args.path, '文件路径', 8192);
    if (/[\0\r\n]/.test(path) || (args.view !== undefined && !['file', 'diff', 'preview'].includes(String(args.view)))) throw new Error('文件查看参数无效');
    if (args.offset !== undefined && (typeof args.offset !== 'number' || !Number.isSafeInteger(args.offset) || args.offset < 0 || args.offset > MAX_PREVIEW_BYTES || args.view !== 'preview')) throw new Error('文件分块参数无效');
    if (args.version !== undefined && (args.view !== 'preview' || typeof args.version !== 'string' || !/^[a-f\d]{64}$/.test(args.version))) throw new Error('文件版本无效');
    if (typeof args.offset === 'number' && args.offset > 0 && args.version === undefined) throw new Error('文件版本无效');
    return false;
  }
  if (['chat', 'project'].includes(item.kind) && op === 'usage') {
    if (args.refresh !== undefined && typeof args.refresh !== 'boolean') throw new Error('用量刷新参数无效');
    return false;
  }
  if (item.kind === 'chat' && op === 'history') {
    if (args.before != null && (typeof args.before !== 'number' || !Number.isSafeInteger(args.before) || args.before < 1)) throw new Error('历史游标无效');
    if (args.version != null) requireString(args.version, '历史版本', 100);
    return false;
  }
  if (['chat', 'project'].includes(item.kind) && item.writable && op === 'models') return false;
  if (item.kind === 'chat' && op === 'activity') {
    if (args.cursor !== undefined) requireString(args.cursor, '历史游标', 4096);
    return false;
  }
  // Loading a saved chat also acquires a write lease, even before it becomes writable.
  if (item.kind === 'chat' && op === 'fork') {
    if (Object.keys(args).some(key => key !== 'lastTurnId')) throw new Error('分支参数无效');
    if (args.lastTurnId !== undefined) requireString(args.lastTurnId, '分支轮次', 200);
    return true;
  }
  if (item.kind === 'chat' && ['takeover', 'release', 'compact', 'archive'].includes(String(op))) {
    if (Object.keys(args).length) throw new Error('会话控制操作不接受额外参数');
    if (['release', 'compact', 'archive'].includes(String(op)) && !item.writable) throw new Error('当前入口无法执行此会话控制操作');
    return true;
  }
  if (['chat', 'project'].includes(item.kind) && item.writable && ['mcp', 'status'].includes(String(op))) {
    if (Object.keys(args).length) throw new Error('查询操作不接受额外参数');
    return false;
  }
  if (item.kind === 'chat' && op === 'respond') {
    if (!item.writable) throw new Error('当前入口无法回应审批');
    requireId(args.id, '审批 ID');
    if (args.decision !== undefined && !['accept', 'decline', 'cancel'].includes(String(args.decision))) throw new Error('审批决定无效');
    if (args.skip !== undefined && typeof args.skip !== 'boolean') throw new Error('跳过标记无效');
    if (args.stepIndex !== undefined && (typeof args.stepIndex !== 'number' || !Number.isSafeInteger(args.stepIndex) || args.stepIndex < 0)) throw new Error('步骤索引无效');
    if (args.cancelled !== undefined && typeof args.cancelled !== 'boolean') throw new Error('取消标记无效');
    if (args.responses !== undefined) {
      if (!Array.isArray(args.responses) || args.responses.length > 20) throw new Error('回答列表格式无效');
      for (const entry of args.responses) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('回答条目格式无效');
        const item = entry as Record<string, unknown>;
        requireString(item.question, '问题', 8000);
        if (item.options !== undefined) {
          if (!Array.isArray(item.options) || item.options.length > 50) throw new Error('选项格式无效');
          for (const opt of item.options) {
            if (!opt || typeof opt !== 'object' || Array.isArray(opt)) throw new Error('选项条目无效');
            const option = opt as Record<string, unknown>;
            requireString(option.id, '选项 ID', 500);
            requireString(option.text, '选项文本', 2000);
          }
        }
        if (item.isMultiSelect !== undefined && typeof item.isMultiSelect !== 'boolean') throw new Error('多选标记无效');
        if (item.selectedOptionIds !== undefined) {
          if (!Array.isArray(item.selectedOptionIds) || item.selectedOptionIds.length > 50) throw new Error('已选选项无效');
          for (const optId of item.selectedOptionIds) requireString(optId, '选项 ID', 500);
        }
        if (item.writeInResponse !== undefined && typeof item.writeInResponse !== 'string') throw new Error('自定义回答格式无效');
        if (typeof item.writeInResponse === 'string' && item.writeInResponse.length > 16000) throw new Error('自定义回答过长');
        if (item.skipped !== undefined && typeof item.skipped !== 'boolean') throw new Error('跳过标记无效');
      }
    }
    if (args.answers !== undefined) {
      if (!args.answers || typeof args.answers !== 'object' || Array.isArray(args.answers) || Object.keys(args.answers).length > 20) throw new Error('回答格式无效');
      for (const answer of Object.values(args.answers)) validateInput(answer);
    }
    return true;
  }
  // Chunked upload to a private host directory; a later message references it by ID.
  if (['chat', 'project'].includes(item.kind) && op === 'upload') {
    if (!item.writable) throw new Error('当前入口无法上传附件');
    validateUploadChunk(args);
    return true;
  }
  if (item.kind === 'chat' && op === 'steer') {
    const attachments = validateAttachmentRefs(args.attachments);
    const text = args.text === '' && attachments.length ? '' : validateInput(args.text);
    if (!item.writable || (!text.trim() && !attachments.length) || text.includes('\0')) throw new Error('当前入口无法补充消息');
    requireId(args.expectedTurnId, '运行轮次');
    return true;
  }
  if (item.kind === 'chat' && op === 'stop') {
    if (!item.writable) throw new Error('当前入口无法停止任务');
    return true;
  }
  if (item.kind === 'chat' && op === 'dequeue') {
    if (!item.writable) throw new Error('当前入口无法调整排队消息');
    requireString(args.messageId, '排队消息', 80);
    if (args.action !== undefined && !['delete', 'steer'].includes(String(args.action))) throw new Error('排队操作无效');
    return true;
  }
  if (item.kind === 'chat' && op === 'queue') return false;
  if ((item.kind === 'chat' && op === 'message') || (item.kind === 'project' && op === 'create')) {
    if (args.model !== undefined) requireId(args.model, '模型');
    if (args.effort !== undefined) requireId(args.effort, '思考强度');
    if (args.collaborationMode !== undefined && !['plan', 'default'].includes(String(args.collaborationMode))) throw new Error('协作模式无效');
    // Official composer: follow-ups queue until the turn ends, or interrupt and run now.
    if (item.kind === 'chat' && args.delivery !== undefined && !['queue', 'now'].includes(String(args.delivery))) throw new Error('投递方式无效');
    if (item.kind === 'project' && args.delivery !== undefined) throw new Error('投递方式无效');
    const attachments = validateAttachmentRefs(args.attachments);
    const text = args.text === '' && attachments.length ? '' : validateInput(args.text);
    if (!item.writable || (!text.trim() && !attachments.length) || text.includes('\0')) throw new Error('当前入口无法投递消息');
    return true;
  }
  if (item.kind === 'plugin') {
    if (op === 'tool') {
      requireString(args.name, '工具名', 256);
      if (args.arguments !== undefined && (!args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments))) throw new Error('工具参数无效');
    }
    // A plugin may embed private bootstrap data in its HTML. The same lease covers every panel request.
    if (item.writable && ['tool', 'launch', 'panel', 'tools'].includes(String(op))) return true;
  }
  throw new Error('不支持的 Agent 操作');
}
