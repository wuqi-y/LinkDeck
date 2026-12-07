import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { artifactUrl, MAX_INDEX_BYTES, verifyFile } from './manifest.ts';
import { UPDATE_BASE_URL, type ReleaseFile } from '../../shared/updates.ts';
import { errorCode } from '../../shared/errors.ts';

export async function fetchIndex(fetchImpl = fetch): Promise<Buffer> {
  const response = await fetchImpl(new URL('index.json', UPDATE_BASE_URL), { signal: AbortSignal.timeout(20_000), redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw new Error(`读取版本历史失败：HTTP ${response.status}`);
  if (!response.body) throw new Error('更新索引响应为空');
  const chunks: Uint8Array[] = []; let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_INDEX_BYTES) throw new Error('更新索引过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function fileSize(file: string) {
  try { return (await stat(file)).size; } catch (error) { if (errorCode(error) === 'ENOENT') return 0; throw error; }
}
/** Version + digest identify the partial file; a server ignoring Range restarts safely. */
export async function downloadFile(file: ReleaseFile, destination: string, progress: (transferred: number, total: number) => void, fetchImpl = fetch) {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  if (await fileSize(destination)) {
    try { await verifyFile(destination, file); progress(file.size, file.size); return; }
    catch { await rm(destination); }
  }
  const partial = `${destination}.${file.sha512.slice(0, 16).replace(/[/+]/g, '_')}.partial`;
  let offset = await fileSize(partial);
  if (offset > file.size) { await rm(partial); offset = 0; }
  if (offset < file.size) {
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(new Error('下载超时，请重试')), 30_000);
    const reset = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new Error('下载长时间无响应，请重试')), 30_000); };
    try {
      const response = await fetchImpl(artifactUrl(file), { signal: controller.signal, redirect: 'error', headers: offset ? { Range: `bytes=${offset}-` } : {} });
      if (!response.ok || !response.body) throw new Error(`下载更新失败：HTTP ${response.status}`);
      if (response.status === 206) {
        if (response.headers.get('content-range') !== `bytes ${offset}-${file.size - 1}/${file.size}`) throw new Error('更新服务器返回了错误的续传范围');
      } else if (response.status === 200) offset = 0;
      else throw new Error(`下载响应不受支持：HTTP ${response.status}`);
      const handle = await open(partial, offset ? 'a' : 'w', 0o600);
      try {
        for await (const chunk of response.body) {
          reset();
          if (offset + chunk.length > file.size) throw new Error('下载内容超过清单大小');
          let written = 0;
          while (written < chunk.length) {
            const count = (await handle.write(chunk, written)).bytesWritten;
            if (!count) throw new Error('无法继续写入更新文件');
            written += count;
          }
          offset += chunk.length; progress(offset, file.size);
        }
      } finally { await handle.close(); }
    } finally { clearTimeout(timer); controller.abort(); }
  }
  try { await verifyFile(partial, file); }
  catch (error) { await rm(partial, { force: true }); throw error; }
  await rename(partial, destination);
}
