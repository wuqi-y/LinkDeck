import type { AgentCaller, FileReference, SourceFile, Report } from './types.ts';
import { errorMessage } from '../../shared/errors.ts';
import { AGY_IMAGE_PREFIX } from '../../shared/agy.ts';
import { CODEX_IMAGE_PREFIX } from '../../shared/codex.ts';
import { escapeHtml, highlightCode } from './agy-highlight.ts';
import { MAX_PREVIEW_BYTES, previewFormat } from '../../shared/file-types.ts';
import { loadPreview } from './agy-file-transfer.ts';
import { mountPreview, previewText } from './agy-file-preview.ts';

function sourceLines(value: SourceFile) {
  const lang = value.path.split('/').pop()!.split('.').pop();
  return value.content.split('\n').map((text, index) => {
    const line = index + 1;
    const selected = value.line !== undefined && line >= value.line && line <= (value.endLine || value.line);
    return `<div class="file-code-line${selected ? ' file-line-selected' : ''}" data-line="${line}">`
      + `<span class="file-line-number" aria-hidden="true">${line}</span>`
      + `<span class="file-source-text">${highlightCode(text, lang)}</span></div>`;
  }).join('');
}

function diffLines(diff: string) {
  let before = 0, after = 0;
  return diff.split('\n').map(text => {
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    let cls = '', left: number | string = '', right: number | string = '';
    if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]); cls = 'diff-hunk'; }
    else if (/^(?:diff |index |--- |\+\+\+ |new file|deleted file)/.test(text)) cls = 'diff-meta';
    else if (text.startsWith('+')) { cls = 'diff-added'; right = after++; }
    else if (text.startsWith('-')) { cls = 'diff-removed'; left = before++; }
    else if (text.startsWith(' ')) { left = before++; right = after++; }
    return `<div class="file-code-line ${cls}"><span class="file-line-number" aria-hidden="true">${left}</span>`
      + `<span class="file-line-number" aria-hidden="true">${right}</span><span class="file-source-text">${escapeHtml(text)}</span></div>`;
  }).join('');
}

export function fileViewer(dialog: HTMLDialogElement, call: AgentCaller, onToast?: Report) {
  const find = <T extends HTMLElement = HTMLElement>(cls: string) => dialog.querySelector<T>('.' + cls)!;
  const path = find('file-path'), notice = find('file-notice'), body = find('file-content');
  const source = find<HTMLButtonElement>('file-view-source'), diff = find<HTMLButtonElement>('file-view-diff'), retry = find<HTMLButtonElement>('file-retry'), copy = find<HTMLButtonElement>('file-copy');
  const preview = find('file-view-preview');
  let sequence = 0, target: FileReference | null = null, result: SourceFile | null = null, controller: AbortController | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const canAnimateClose = () => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return false;
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    const rect = dialog.getBoundingClientRect?.();
    return Boolean(rect && rect.width > 0);
  };

  function showDialog() {
    clearTimeout(closeTimer);
    if (!dialog.open) {
      dialog.dataset.state = 'closed';
      dialog.showModal();
      if (canAnimateClose()) {
        requestAnimationFrame(() => {
          if (dialog.open) dialog.dataset.state = 'open';
        });
      } else {
        dialog.dataset.state = 'open';
      }
    } else {
      dialog.dataset.state = 'open';
    }
  }

  function reset() {
    clearTimeout(closeTimer);
    controller?.abort();
    body.replaceChildren();
    body.classList.remove('file-content-preview');
    delete dialog.dataset.mediaKind;
    delete dialog.dataset.imageOnly;
    result = null;
  }

  function close() {
    sequence++;
    reset();
    target = result = null;
    path.textContent = notice.textContent = '';
    delete dialog.dataset.state;
    if (dialog.open) dialog.close();
  }

  function dismiss() {
    if (!dialog.open) return;
    if (!canAnimateClose()) {
      close();
      return;
    }
    sequence++;
    dialog.dataset.state = 'closed';
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      close();
    }, 170);
  }

  async function open(reference: FileReference, view?: string) {
    const request = ++sequence;
    reset();
    controller = new AbortController();
    const { signal } = controller;
    const format = previewFormat(reference.path);
    target = { path: reference.path, view: view || (reference.view === 'diff' ? 'diff' : format ? 'preview' : 'file') };
    const codexImage = target.path.startsWith(CODEX_IMAGE_PREFIX);
    const historyImage = codexImage || target.path.startsWith(AGY_IMAGE_PREFIX);
    const displayPath = (value: string) => codexImage ? value.slice(value.lastIndexOf('/') + 1)
      : historyImage ? value.slice(AGY_IMAGE_PREFIX.length) : value;
    path.textContent = displayPath(target.path);
    notice.textContent = '正在从本地 Client 读取' + (target.view === 'diff' ? '差异' : '文件') + '…';
    notice.setAttribute('role', 'status');
    body.setAttribute('aria-busy', 'true');
    copy.disabled = true;
    retry.hidden = true;
    source.setAttribute('aria-pressed', String(target.view === 'file'));
    diff.setAttribute('aria-pressed', String(target.view === 'diff'));
    preview.hidden = !format;
    preview.setAttribute('aria-pressed', String(target.view === 'preview'));
    source.hidden = Boolean(format && !format.text);
    diff.hidden = historyImage;
    if (target.view === 'preview' && format?.kind === 'image') {
      dialog.dataset.mediaKind = 'image';
      if (source.hidden && diff.hidden) dialog.dataset.imageOnly = 'true';
    } else {
      dialog.dataset.mediaKind = target.view === 'preview' ? 'preview' : 'code';
    }
    showDialog();
    const report = (message: string) => {
      if (request !== sequence) return;
      notice.textContent = message;
      notice.setAttribute('role', 'alert');
      retry.hidden = false;
    };
    try {
      if (target.view === 'preview') {
        const value = await loadPreview(target.path, call, signal, (read, size) => {
          if (request === sequence) notice.textContent = `正在从本地 Client 读取… ${size ? Math.floor(read / size * 100) : 100}%`;
        });
        signal.throwIfAborted();
        path.textContent = displayPath(value.path);
        body.classList.add('file-content-preview');
        notice.textContent = format!.kind === 'html' ? 'HTML 预览'
          : format!.kind === 'markdown' ? 'Markdown 预览（图片资源不会自动读取）'
            : format!.kind === 'image' ? '双指捏合或双击缩放，放大后可拖动查看' : '本地文件预览';
        await mountPreview(body, value, signal, report, dismiss);
        return;
      }
      // Text artifacts use the same chunk transfer as their previews, so the
      // source tab also works for an HTML/SVG larger than a single socket frame.
      let value;
      if (target.view === 'file' && format?.text) {
        const file = await loadPreview(target.path, call, signal);
        value = { path: file.path, view: 'file', content: previewText(file.bytes), line: file.line, endLine: file.endLine };
      } else value = await call<SourceFile>('file', { ...target });
      // Switching files, chats or devices invalidates every older response.
      // Cached file bytes can outlive the dialog that originally requested them.
      if (request !== sequence) return;
      if (!value || typeof value.path !== 'string' || value.view !== target.view
        || (value.view === 'file' ? typeof value.content !== 'string' : typeof value.diff !== 'string')) throw new Error('本地 Client 返回的文件内容无效');
      result = value;
      path.textContent = value.path;
      if (value.view === 'diff') {
        notice.textContent = value.diff ? '当前工作区相对 HEAD 的差异（包含已暂存和未暂存修改；新文件与空文件比较）' : '当前文件与 HEAD 没有差异';
        body.innerHTML = value.diff ? diffLines(value.diff!) : '';
      } else {
        notice.textContent = value.content ? '本地文件的当前内容' : '本地文件为空';
        body.innerHTML = sourceLines(value);
        body.querySelector('.file-line-selected')?.scrollIntoView({ block: 'center' });
      }
      copy.disabled = false;
    } catch (error) {
      if (request !== sequence) return;
      report(errorMessage(error));
    } finally {
      if (request === sequence) body.setAttribute('aria-busy', 'false');
    }
  }

  /** A file still in the composer: read in this browser, never sent to the host. */
  async function openLocal(file: Blob, name: string) {
    const request = ++sequence;
    reset();
    controller = new AbortController();
    const { signal } = controller;
    target = null;
    path.textContent = name;
    notice.textContent = '正在读取本地附件…';
    notice.setAttribute('role', 'status');
    body.setAttribute('aria-busy', 'true');
    copy.disabled = true;
    retry.hidden = source.hidden = diff.hidden = preview.hidden = true;
    const format = previewFormat(name);
    if (format?.kind === 'image') {
      dialog.dataset.mediaKind = 'image';
      dialog.dataset.imageOnly = 'true';
    } else {
      dialog.dataset.mediaKind = format ? 'preview' : 'code';
    }
    showDialog();
    const report = (message: string) => {
      if (request !== sequence) return;
      notice.textContent = message;
      notice.setAttribute('role', 'alert');
    };
    try {
      if (file.size > MAX_PREVIEW_BYTES) throw new Error('附件超过 20 MiB 预览上限');
      const bytes = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      if (format) {
        body.classList.add('file-content-preview');
        notice.textContent = format.kind === 'image' ? '附件图片预览（尚未发送）· 双击或双指缩放' : '附件预览（尚未发送）';
        await mountPreview(body, { path: name, mime: format.mime, size: bytes.length, version: '', bytes }, signal, report, dismiss);
        return;
      }
      const content = previewText(bytes);
      result = { path: name, view: 'file', content };
      notice.textContent = content ? '附件内容（尚未发送）' : '附件为空';
      body.innerHTML = sourceLines(result);
      copy.disabled = false;
    } catch (error) {
      if (request === sequence && !signal.aborted) report(errorMessage(error));
    } finally {
      if (request === sequence) body.setAttribute('aria-busy', 'false');
    }
  }

  preview.onclick = () => { if (target) void open(target, 'preview'); };
  source.onclick = () => { if (target) void open(target, 'file'); };
  diff.onclick = () => { if (target) void open(target, 'diff'); };
  retry.onclick = () => { if (target) void open(target, target.view); };
  find('file-close').onclick = dismiss;
  const cancel = (event: Event) => { event.preventDefault(); dismiss(); };
  const onBackdropClick = (event: MouseEvent) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect?.();
    if (!rect || !rect.width) return;
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) dismiss();
  };
  dialog.addEventListener('cancel', cancel);
  dialog.addEventListener('click', onBackdropClick);
  copy.onclick = async () => {
    if (!result) return;
    const request = sequence;
    try {
      await navigator.clipboard.writeText(result.view === 'diff' ? result.diff! : result.content);
      if (request === sequence) onToast?.('已复制代码');
    } catch {
      if (request === sequence) { notice.textContent = '复制失败，请检查浏览器剪贴板权限'; notice.setAttribute('role', 'alert'); }
    }
  };
  return {
    open,
    openLocal,
    close,
    dispose() {
      close();
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('click', onBackdropClick);
      preview.onclick = source.onclick = diff.onclick = retry.onclick = copy.onclick = null;
      find('file-close').onclick = null;
    },
  };
}
