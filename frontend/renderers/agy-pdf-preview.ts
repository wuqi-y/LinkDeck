import type { PDFPageProxy, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { Report } from './types.ts';
import { errorMessage } from '../../shared/errors.ts';
export async function mountPdf(body: HTMLElement, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal, report: Report, load = () => import('pdfjs-dist/legacy/build/pdf.mjs')) {
  const pdfjs = await load();
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
  // PDF.js renders pages only. Never execute PDF actions or open embedded links.
  const task = pdfjs.getDocument({ data: bytes, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/',
    // Parsing uses the bundled worker; painting uses our single bounded canvas.
    disableWorkerRendering: true, stopAtErrors: true });
  let renderTask: RenderTask | undefined, currentPage: PDFPageProxy | undefined;
  const canvas = document.createElement('canvas');
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    renderTask?.cancel();
    canvas.width = canvas.height = 0;
    // PDF.js destruction is asynchronous and can reject while a worker exits.
    // Report cleanup failures to diagnostics after the viewer has been removed.
    void task.destroy().catch(error => console.error('PDF 资源释放失败', error));
  };
  signal.addEventListener('abort', dispose, { once: true });
  task.onPassword = (update: (password: string | Error) => void) => update(new Error('此 PDF 需要密码，请在本机查看'));
  let doc: PDFDocumentProxy;
  try { doc = await task.promise; }
  catch (error) { dispose(); throw error; }
  signal.throwIfAborted();
  const controls = document.createElement('div');
  controls.className = 'file-pdf-controls';
  const previous = document.createElement('button'), next = document.createElement('button'), label = document.createElement('span');
  previous.type = next.type = 'button';
  previous.textContent = '上一页'; next.textContent = '下一页';
  controls.append(previous, label, next);
  canvas.className = 'file-pdf-page';
  canvas.setAttribute('role', 'img');
  body.replaceChildren(controls, canvas);
  let pageNumber = 1, busy = false;
  async function render(number: number) {
    if (busy || signal.aborted) return;
    busy = true;
    previous.disabled = next.disabled = true;
    try {
      currentPage?.cleanup();
      currentPage = await doc.getPage(number);
      signal.throwIfAborted();
      const base = currentPage.getViewport({ scale: 1 });
      const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
      const width = Math.max(240, body.clientWidth - 40 || 760);
      // One page at a time and a pixel budget keep large PDFs usable on phones.
      const scale = Math.min(width / base.width, 2.5, 8192 / Math.max(base.width, base.height) / dpr,
        Math.sqrt(8_000_000 / (base.width * base.height)) / dpr);
      const viewport = currentPage.getViewport({ scale: scale * dpr });
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      canvas.setAttribute('aria-label', `PDF 第 ${number} 页，共 ${doc.numPages} 页`);
      renderTask = currentPage.render({ canvasContext: canvas.getContext('2d')!, canvas, viewport });
      await renderTask.promise;
      signal.throwIfAborted();
      pageNumber = number;
      label.textContent = `${number} / ${doc.numPages}`;
    } catch (error) {
      if (!signal.aborted) report('PDF 渲染失败：' + errorMessage(error));
    } finally {
      busy = false;
      previous.disabled = pageNumber <= 1;
      next.disabled = pageNumber >= doc.numPages;
    }
  }
  previous.onclick = () => { void render(pageNumber - 1); };
  next.onclick = () => { void render(pageNumber + 1); };
  await render(1);
}
