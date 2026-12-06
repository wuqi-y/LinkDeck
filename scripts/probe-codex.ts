import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import WebSocket from 'ws';
import { localCodexUrl } from '../shared/codex.ts';
export { localCodexUrl } from '../shared/codex.ts';
import { errorMessage } from '../shared/errors.ts';
import { openCodexSocket, codexSocketPath } from '../client/codex/socket.ts';
import { inspectSharedService } from '../client/codex/discovery.ts';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_PAGES = 100;
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('app-server 返回了无效对象');
  return value as RecordValue;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('app-server 返回了无效元数据');
  return value;
}

/** Active RPC diagnostic: no turns are submitted, but initialize can mutate
 * daemon identity. Use only with explicit opt-in on an isolated backend. */
export async function inspectCodexConnection(socket: WebSocket, timeoutMs = 5000, referenceThreadId?: string) {
  let sequence = 0;
  let pending: { id: number; resolve(value: RecordValue): void; reject(error: Error): void } | undefined;
  let failure: Error | undefined;
  const fail = (error: Error) => { failure = error; pending?.reject(error); };
  const onClose = () => fail(new Error('app-server 连接已关闭；没有执行或重放任何写入'));
  const onMessage = (data: WebSocket.RawData, binary: boolean) => {
    try {
      if (binary || Buffer.byteLength(data.toString()) > MAX_RESPONSE_BYTES) throw new Error('app-server 响应格式或大小无效');
      const message = record(JSON.parse(data.toString()));
      if (typeof message.method === 'string') {
        // A diagnostic connection cannot become an approval owner by accident.
        if ('id' in message) throw new Error('收到服务端调用；诊断不处理审批或工具执行，已断开');
        return;
      }
      if (!pending || message.id !== pending.id) throw new Error('app-server 响应 ID 不匹配');
      if ('error' in message) {
        const error = record(message.error);
        throw new Error(`app-server RPC ${String(error.code)}：${text(error.message)}`);
      }
      pending.resolve(record(message.result));
    } catch (error) { fail(error instanceof Error ? error : new Error(errorMessage(error))); }
  };
  socket.on('error', fail);
  socket.on('close', onClose);
  socket.on('message', onMessage);
  const request = async (method: string, params: RecordValue) => {
    if (failure) throw failure;
    const id = ++sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<RecordValue>((resolve, reject) => {
        pending = { id, resolve, reject };
        timer = setTimeout(() => fail(new Error(`${method} 确认超时；诊断不会重试`)), timeoutMs);
        socket.send(JSON.stringify({ id, method, params }));
      });
    } finally { clearTimeout(timer); pending = undefined; }
  };
  try {
    if (referenceThreadId && !UUID.test(referenceThreadId)) throw new Error('参考会话 ID 必须是 UUID');
    if (socket.readyState !== WebSocket.OPEN) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onOpen: () => void = () => {};
      try {
        await new Promise<void>((resolve, reject) => {
          if (failure) { reject(failure); return; }
          pending = { id: 0, resolve: () => resolve(), reject };
          onOpen = resolve;
          socket.once('open', onOpen);
          timer = setTimeout(() => fail(new Error('app-server WebSocket 握手超时')), timeoutMs);
        });
      } finally { clearTimeout(timer); pending = undefined; socket.off('open', onOpen); }
    }
    const initialized = await request('initialize', {
      clientInfo: { name: 'remote_ssh_probe', title: 'Remote SSH connection diagnostic', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    const server = {
      userAgent: text(initialized.userAgent), codexHome: text(initialized.codexHome),
      platformFamily: text(initialized.platformFamily), platformOs: text(initialized.platformOs),
    };
    socket.send(JSON.stringify({ method: 'initialized', params: {} }));
    const diagnostics = record((await request('server/diagnostics', {})).process);
    if (!Number.isSafeInteger(diagnostics.id) || Number(diagnostics.id) <= 0) throw new Error('app-server 未返回有效进程 ID');
    const ids = new Set<string>(), cursors = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await request('thread/loaded/list', { limit: 100, ...(cursor && { cursor }) });
      if (!Array.isArray(result.data) || result.data.some(id => typeof id !== 'string' || !UUID.test(id))) throw new Error('app-server 已加载会话列表无效');
      for (const id of result.data) ids.add(id);
      if (result.nextCursor === null) {
        return { status: 'connected' as const, server: { ...server, processId: Number(diagnostics.id) },
          loadedThreadCount: ids.size, ...(referenceThreadId && { referenceThreadLoaded: ids.has(referenceThreadId) }),
          desktopOwnership: 'unverified' as const, writesTested: false };
      }
      cursor = text(result.nextCursor);
      if (cursors.has(cursor)) throw new Error('app-server 重复返回分页游标');
      cursors.add(cursor);
    }
    throw new Error('app-server 会话分页超过诊断上限');
  } finally {
    // terminate closes only this client connection, never the server process.
    socket.terminate();
    socket.off('message', onMessage);
    socket.off('close', onClose);
    socket.off('error', fail);
    // ws may emit an asynchronous error when terminated during its HTTP handshake.
    socket.once('error', () => {});
  }
}

export async function probeCodex(socketPath: string, referenceThreadId?: string) {
  if (referenceThreadId && !UUID.test(referenceThreadId)) throw new Error('参考会话 ID 必须是 UUID');
  const socket = await openCodexSocket('unix://' + await codexSocketPath(socketPath));
  return inspectCodexConnection(socket, 5000, referenceThreadId);
}


async function main() {
  const { values } = parseArgs({ options: { socket: { type: 'string' }, url: { type: 'string' }, thread: { type: 'string' }, rpc: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('用法：node --import=tsx scripts/probe-codex.ts [--socket /绝对路径/app-server.sock | --url unix://] [--rpc [--thread 会话UUID]]\n默认仅检查 Unix socket 和进程，不建立 RPC 连接。--rpc 会初始化客户端，可能修改共享后台身份，仅用于隔离测试后台；此模式也支持数字回环 WebSocket。');
    return;
  }
  if (values.socket && values.url) throw new Error('--socket 和 --url 只能指定一个');
  if (values.thread && !values.rpc) throw new Error('读取会话元数据需要 --rpc；初始化可能修改共享后台身份，请仅在隔离测试后台使用');
  if (values.thread && !UUID.test(values.thread)) throw new Error('参考会话 ID 必须是 UUID');
  const url = values.url ? localCodexUrl(values.url) : undefined;
  const socketPath = values.socket ?? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'app-server-control', 'app-server-control.sock');
  const endpoint = url ? { url } : { socket: socketPath };
  try {
    const result = values.rpc
      ? url ? await inspectCodexConnection(await openCodexSocket(url), 5000, values.thread) : await probeCodex(socketPath, values.thread)
      : { status: 'socket-found', ...await inspectSharedService(url || 'unix://' + socketPath), rpcInitialized: false, writesTested: false };
    console.log(JSON.stringify({ ...endpoint, ...result }, null, 2));
  }
  catch (error) {
    console.log(JSON.stringify({ status: 'unavailable', ...endpoint, error: errorMessage(error), writesTested: false }, null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(errorMessage(error)); process.exitCode = 1; });
}
