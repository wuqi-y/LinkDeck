import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { relative, isAbsolute, sep, resolve } from 'node:path';
import * as zlib from 'node:zlib';
import { promisify } from 'node:util';
import type { CodexFileChangeSummary, CodexImage, CodexQuestionAnswer } from '../../shared/codex.ts';
export interface HistoryRow {
  offset: number;
  role: string;
  text: string;
  at?: number;
  kind?: string;
  turnId?: string;
  phase?: 'commentary' | 'final_answer';
  changes?: CodexFileChangeSummary[];
  callId?: string;
  qa?: CodexQuestionAnswer[];
  answers?: Record<string, string[]>;
  images?: CodexImage[];
  memoryCitation?: import('../../shared/codex.ts').CodexMemoryCitation;
  hookRun?: import('../../shared/codex.ts').CodexHookRun;
}
const PAGE_BYTES = 96 * 1024;
const MAX_RECORD_BYTES = 8 * 1024 * 1024;

/** Windows paths compare without case: realpath returns the stored case, the caller may use another. */
export function samePath(a: string, b: string, platform = process.platform) {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Cursor units are bytes, so older pages remain stable as a live log grows. */
export async function readJsonlPage<Row extends { offset: number | string; role: string }>(root: string, file: string, args: { before?: number; version?: string }, row: (value: unknown, offset: number, end: number) => Row | null | undefined | '' | 0, validate?: (metadata: unknown) => void) {
  const base = await realpath(root), target = await realpath(file);
  const rel = relative(resolve(root), resolve(file));
  // path.relative treats a leading `/` as absolute on Windows, so a junction to a
  // UNC path would pass the relative check; the prefix check rejects it.
  const rootPrefix = base.endsWith(sep) ? base : base + sep;
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !samePath(target, resolve(base, rel)) || !samePath(target.slice(0, rootPrefix.length), rootPrefix)) throw new Error('会话记录路径异常：超出允许目录或包含符号链接');
  const fd = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) throw new Error('会话记录不是普通文件');
    if (!samePath(await realpath(file), target)) throw new Error('会话记录路径在读取时发生变化');
    let contents: Buffer | undefined;
    if (file.endsWith('.zst')) {
      if (!zlib.zstdDecompress) throw new Error('当前 Node 版本无法读取 Zstandard 压缩的会话');
      const limit = 128 * 1024 * 1024;
      if (stat.size > limit) throw new Error('压缩会话过大，请在桌面端查看');
      contents = await promisify(zlib.zstdDecompress)(await fd.readFile(), { maxOutputLength: limit });
    }
    // Cursors always refer to uncompressed JSONL bytes, including after Codex compresses a log.
    const length = contents?.length ?? stat.size;
    const read = async (size: number, position: number) => {
      if (contents) return contents.subarray(position, position + size);
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await fd.read(bytes, 0, size, position);
      return bytes.subarray(0, bytesRead);
    };
    if (validate) {
      let size = Math.min(length, 64 * 1024);
      for (;;) {
        const data = await read(size, 0), newline = data.indexOf(10);
        if (newline >= 0) { validate(JSON.parse(data.toString('utf8', 0, newline))); break; }
        if (data.length < size || size >= length || size >= MAX_RECORD_BYTES) throw new Error('会话记录元数据不完整或过大');
        size = Math.min(size * 2, length, MAX_RECORD_BYTES);
      }
    }
    const version = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    if (!args.before && args.version === version) return { unchanged: true, version };
    const end = Math.min(args.before ?? length, length);
    let start = Math.max(0, end - PAGE_BYTES), chunk: Buffer, offset: number;
    for (;;) {
      const readStart = Math.max(0, start - 1);
      chunk = await read(end - readStart, readStart);
      offset = start === 0 ? 0 : chunk.indexOf(10) + 1;
      if (start === 0 || (offset > 0 && chunk.indexOf(10, offset) >= 0)) { start = readStart; break; }
      if (end - readStart >= MAX_RECORD_BYTES) throw new Error('单条会话记录超过 8 MiB，请在桌面端查看');
      // Leave one byte for checking whether the first record crosses a boundary.
      start = Math.max(0, end - Math.min(MAX_RECORD_BYTES - 1, (end - readStart) * 2));
    }
    const messages: Row[] = [];
    const before = start + offset || null;
    let position = offset, total = 0;
    while (position < chunk.length) {
      const next = chunk.indexOf(10, position);
      if (next < 0) break; // An incomplete append is not a corrupt record.
      const text = chunk.toString('utf8', position, next);
      if (text.trim()) {
        const message = row(JSON.parse(text), start + position, start + next + 1);
        if (message) { total += Buffer.byteLength(JSON.stringify(message)); messages.push(message); }
      }
      position = next + 1;
    }
    if (total > 768 * 1024) throw new Error('本页会话内容超过传输上限，请在桌面端查看');
    return { messages, before, version, end: start + position };
  } finally { await fd.close(); }
}
