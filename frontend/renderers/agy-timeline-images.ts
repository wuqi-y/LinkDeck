import { errorMessage } from '../../shared/errors.ts';
import { loadPreview } from './agy-file-transfer.ts';
import type { AgentCaller } from './types.ts';

const CONCURRENT_PREVIEWS = 3;

export function mountTimelineImages(timeline: HTMLElement, root: HTMLElement, call: AgentCaller) {
  const images = new Map<HTMLButtonElement, { controller?: AbortController; url?: string; failed?: boolean }>();
  const waiting = new Set<HTMLButtonElement>();
  let active = 0;

  async function load(button: HTMLButtonElement) {
    const entry = images.get(button);
    if (!entry || entry.controller) return;
    const { signal } = entry.controller = new AbortController();
    const placeholder = button.querySelector('span')!;
    const unavailable = (error: unknown) => {
      if (signal.aborted) return;
      entry.failed = true;
      if (entry.url) { URL.revokeObjectURL(entry.url); delete entry.url; }
      placeholder.textContent = '图片无法加载';
      button.title = errorMessage(error);
      button.replaceChildren(placeholder);
    };
    placeholder.textContent = '正在加载图片…';
    try {
      const file = await loadPreview(button.dataset.path!, call, signal);
      signal.throwIfAborted();
      const image = document.createElement('img');
      image.alt = '会话图片';
      image.decoding = 'async';
      image.addEventListener('error', () => unavailable('浏览器无法显示这张图片'), { once: true });
      image.src = entry.url = URL.createObjectURL(new Blob([file.bytes], { type: file.mime }));
      button.replaceChildren(image);
    } catch (error) { unavailable(error); }
  }

  function readWaiting() {
    for (const button of waiting) {
      if (active >= CONCURRENT_PREVIEWS) break;
      waiting.delete(button);
      active++;
      void load(button).finally(() => { active--; readWaiting(); });
    }
  }

  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      const button = entry.target as HTMLButtonElement;
      if (!entry.isIntersecting || !images.has(button)) continue;
      observer?.unobserve(button);
      waiting.add(button);
    }
    readWaiting();
  }, { root, rootMargin: '200px 0px' });

  function remove(button: HTMLButtonElement) {
    const entry = images.get(button)!;
    observer?.unobserve(button);
    waiting.delete(button);
    entry.controller?.abort();
    if (entry.url) URL.revokeObjectURL(entry.url);
    images.delete(button);
  }

  return {
    sync(retryFailed = false) {
      // Reconnection retries misses while preserving successfully loaded thumbnails.
      for (const [button, entry] of images) if (!timeline.contains(button) || (retryFailed && entry.failed)) remove(button);
      for (const button of timeline.querySelectorAll<HTMLButtonElement>('.agy-user-image')) {
        if (images.has(button)) continue;
        images.set(button, {});
        if (observer) observer.observe(button);
        else waiting.add(button);
      }
      readWaiting();
    },
    dispose() {
      for (const button of images.keys()) remove(button);
      observer?.disconnect();
    },
  };
}
