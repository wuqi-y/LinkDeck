import { requireId, requireString } from './protocol.ts';

export const MIRROR_FILE_CHUNK_BYTES = 48 * 1024;
export const MIRROR_FILE_MAX_BYTES = 64 * 1024 * 1024;
export const MIRROR_FILE_TOTAL_BYTES = 128 * 1024 * 1024;
export const MIRROR_FILE_MAX_COUNT = 16;
export interface MirrorFile { name: string; size: number; type: string; lastModified?: number }
export interface MirrorFileChooser { chooserId: string; documentId: string; multiple: boolean; accept: string }
interface Scope { documentId: string; chooserId: string }
export type MirrorFileCommand = Scope & (
  { op: 'file-begin'; files: MirrorFile[] } |
  { op: 'file-chunk'; uploadId: string; index: number; sequence: number; offset: number; data: string } |
  { op: 'file-commit'; uploadId: string } |
  { op: 'file-cancel' }
);
function integer(value: unknown, name: string, max: number, min = 0) {
  if (!Number.isSafeInteger(value) || Number(value) < min || Number(value) > max) throw new Error(`${name}无效`);
  return value as number;
}
function file(value: unknown): MirrorFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('上传文件属性无效');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !['name', 'size', 'type', 'lastModified'].includes(key))) throw new Error('上传文件不接受路径或额外属性');
  const name = requireString(v.name, '上传文件名', 240);
  // Chrome derives File.name from basename. Preserve it inside a generated
  // directory, but reject separators and platform-specific path aliases.
  if (name === '.' || name === '..' || /[\\/<>:"|?*]/.test(name) || [...name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || /[. ]$/.test(name) || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) throw new Error('上传文件名无效');
  const size = integer(v.size, '上传文件大小', MIRROR_FILE_MAX_BYTES);
  const type = requireString(v.type ?? '', '上传文件类型', 200, 0);
  if ([...type].some(char => [0, 10, 13].includes(char.charCodeAt(0)))) throw new Error('上传文件类型无效');
  const lastModified = v.lastModified === undefined ? undefined : integer(v.lastModified, '上传文件修改时间', 8640000000000000);
  return { name, size, type, ...(lastModified !== undefined && { lastModified }) };
}
export function mirrorFileCommand(value: unknown): MirrorFileCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('上传请求无效');
  const v = value as Record<string, unknown>, scope = { documentId: requireId(v.documentId, '上传文档'), chooserId: requireId(v.chooserId, '文件选择器') };
  if (v.op === 'file-cancel') return { ...scope, op: v.op };
  if (v.op === 'file-begin') {
    if (!Array.isArray(v.files) || v.files.length < 1 || v.files.length > MIRROR_FILE_MAX_COUNT) throw new Error('上传文件数量无效');
    const files = v.files.map(file);
    if (files.reduce((sum, row) => sum + row.size, 0) > MIRROR_FILE_TOTAL_BYTES) throw new Error('上传文件总大小超过 128 MiB');
    return { ...scope, op: v.op, files };
  }
  const uploadId = requireId(v.uploadId, '上传 ID');
  if (v.op === 'file-commit') return { ...scope, op: v.op, uploadId };
  if (v.op !== 'file-chunk') throw new Error('不支持的上传操作');
  const data = requireString(v.data, '上传数据块', MIRROR_FILE_CHUNK_BYTES / 3 * 4);
  if (data.length % 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error('上传数据块无效');
  return { ...scope, op: v.op, uploadId, data, index: integer(v.index, '上传文件索引', MIRROR_FILE_MAX_COUNT - 1), sequence: integer(v.sequence, '上传数据序号', Number.MAX_SAFE_INTEGER, 1), offset: integer(v.offset, '上传数据位置', MIRROR_FILE_MAX_BYTES) };
}
