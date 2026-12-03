import { previewFormat } from '../shared/file-types.mjs';

export function previewText(bytes) {
  if (bytes.includes(0)) throw new Error('文件不是 UTF-8 文本，无法显示');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { throw new Error('文件不是 UTF-8 文本，无法显示', { cause: error }); }
}

function mediaPreview(body, value, format, signal, report) {
  const node = document.createElement(format.kind === 'image' ? 'img' : format.kind);
  const url = URL.createObjectURL(new Blob([value.bytes], { type: format.mime }));
  signal.addEventListener('abort', () => {
    node.onerror = null;
    if (format.kind !== 'image') node.pause();
    node.removeAttribute('src');
    if (format.kind !== 'image') node.load();
    URL.revokeObjectURL(url);
  }, { once: true });
  node.className = 'file-preview-media';
  if (format.kind === 'image') node.alt = value.path.split('/').pop();
  else { node.controls = true; node.preload = 'metadata'; }
  node.onerror = () => { if (!signal.aborted) report('文件解码失败：文件已损坏或浏览器不支持此媒体编码'); };
  node.src = url;
  body.replaceChildren(node);
}

export function parseTable(text, delimiter) {
  const rows = [];
  let row = [], field = '', quoted = false, ended = false, cells = 0;
  const add = () => {
    if (++cells > 50_000) throw new Error('表格超过 50,000 个单元格预览上限，请在本机查看');
    row.push(field); field = ''; ended = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; ended = true; }
      continue;
    }
    if (char === delimiter) add();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      add(); rows.push(row); row = [];
    } else if (char === '"' && !field && !ended) quoted = true;
    else {
      if (ended || char === '"') throw new Error('表格引号格式无效');
      field += char;
    }
  }
  if (quoted) throw new Error('表格存在未闭合的引号');
  if (field || row.length || ended) { add(); rows.push(row); }
  return rows;
}

function tablePreview(body, text, mime) {
  const table = document.createElement('table');
  table.className = 'file-preview-table';
  for (const [index, row] of parseTable(text, mime === 'text/csv' ? ',' : '\t').entries()) {
    const tr = document.createElement('tr');
    for (const value of row) {
      const td = document.createElement(index ? 'td' : 'th');
      td.textContent = value;
      tr.append(td);
    }
    table.append(tr);
  }
  body.replaceChildren(table);
}

function htmlPreview(body, text, signal, report) {
  const frame = document.createElement('iframe');
  frame.title = 'HTML 静态预览';
  frame.className = 'file-preview-html';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  // A separate response policy permits document styles without weakening the
  // app's CSP. Only its trusted bootstrap runs; user scripts/network are denied.
  frame.src = '/file-frame';
  let sent = false;
  const timeout = setTimeout(() => report('HTML 预览加载超时，请重试'), 15000);
  const receive = event => {
    if (signal.aborted || event.source !== frame.contentWindow || event.origin !== 'null') return;
    if (event.data?.fileReady === true && !sent) {
      sent = true;
      frame.contentWindow.postMessage({ fileHtml: text }, '*');
    } else if (event.data?.fileRendered === true && sent) clearTimeout(timeout);
  };
  window.addEventListener('message', receive);
  signal.addEventListener('abort', () => {
    clearTimeout(timeout);
    window.removeEventListener('message', receive);
    frame.removeAttribute('src');
  }, { once: true });
  body.replaceChildren(frame);
}

export async function mountPreview(body, value, signal, report) {
  signal.throwIfAborted();
  const format = previewFormat(value.path);
  if (!format) throw new Error('此格式暂不支持预览');
  if (['image', 'video', 'audio'].includes(format.kind)) return mediaPreview(body, value, format, signal, report);
  if (format.kind === 'pdf') {
    const { mountPdf } = await import('./agy-pdf-preview.mjs');
    signal.throwIfAborted();
    return mountPdf(body, value.bytes, signal, report);
  }
  const text = previewText(value.bytes);
  if (format.kind === 'html') return htmlPreview(body, text, signal, report);
  if (format.kind === 'table') return tablePreview(body, text, format.mime);
  const { default: MarkdownIt } = await import('./markdown-it.mjs');
  signal.throwIfAborted();
  const md = new MarkdownIt({ html: false, linkify: true });
  // Document preview never fetches another local file or a remote tracking image.
  md.disable('image');
  md.renderer.rules.link_open = (tokens, i, options, _env, renderer) => {
    tokens[i].attrSet('target', '_blank');
    tokens[i].attrSet('rel', 'noopener noreferrer');
    return renderer.renderToken(tokens, i, options);
  };
  const article = document.createElement('article');
  article.className = 'markdown file-preview-document';
  article.innerHTML = md.render(text);
  body.replaceChildren(article);
}
