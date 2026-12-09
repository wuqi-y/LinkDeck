import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { reactDom } from './helpers/react-dom.mjs';
import { Socket, environment } from './helpers/transport.mjs';
import { timelineDom } from './helpers/timeline-dom.mjs';

test('viewport shell blocks page pinch-zoom outside image stages and tracks orientation transitions', async t => {
  const dom = await reactDom(t, 390);
  dom.window.innerHeight = 844;
  const { useViewportShell } = await import('../frontend/ui/viewport.ts');
  function Host() {
    useViewportShell();
    return createElement('div', null,
      createElement('div', { id: 'page-area' }),
      createElement('div', { id: 'zoom-area', 'data-allow-pinch': 'true' }),
    );
  }
  await dom.render(createElement(Host));

  assert.equal(dom.document.documentElement.dataset.orientation, 'portrait');
  assert.equal(dom.document.documentElement.dataset.mobileLandscape, undefined);

  const dispatchTouch = (targetId, touchCount) => {
    const event = new dom.window.Event('touchstart', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'touches', { value: Array.from({ length: touchCount }, () => ({ clientX: 100, clientY: 100 })) });
    dom.document.getElementById(targetId).dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(dispatchTouch('page-area', 2), true, 'multi-touch zoom on normal page must be blocked');
  assert.equal(dispatchTouch('page-area', 1), false, 'single-finger scroll/tap must stay allowed');
  assert.equal(dispatchTouch('zoom-area', 2), false, 'pinch zoom inside image lightbox must stay allowed');

  const wheel = new dom.window.Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(wheel, { ctrlKey: true, deltaY: -10 });
  dom.window.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, true, 'Ctrl+wheel browser zoom must be blocked');

  // Switch to mobile landscape (e.g. iPhone landscape 844x390)
  await dom.act(async () => {
    dom.window.innerWidth = 844;
    dom.window.innerHeight = 390;
    dom.window.dispatchEvent(new dom.window.Event('orientationchange'));
  });
  assert.equal(dom.document.documentElement.dataset.orientation, 'landscape');
  assert.equal(dom.document.documentElement.dataset.mobileLandscape, 'true');
  assert.equal(dom.document.documentElement.style.getPropertyValue('--vvh'), '390px');

  // Rotate back to portrait
  await dom.act(async () => {
    dom.window.innerWidth = 390;
    dom.window.innerHeight = 844;
    dom.window.dispatchEvent(new dom.window.Event('orientationchange'));
  });
  assert.equal(dom.document.documentElement.dataset.orientation, 'portrait');
  assert.equal(dom.document.documentElement.dataset.mobileLandscape, undefined);
  assert.equal(dom.document.documentElement.style.getPropertyValue('--vvh'), '844px');
});

test('image preview mounts an interactive zoom lightbox with toolbar zoom, rotate, double-click and cleanup', async t => {
  const { document } = timelineDom(t);
  const { mountPreview } = await import('../frontend/renderers/agy-file-preview.ts');
  const revoked = [];
  t.mock.method(URL, 'createObjectURL', () => 'blob:zoom-test');
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  const body = document.createElement('div');
  const controller = new AbortController();
  await mountPreview(body, { path: 'shot.png', bytes: new Uint8Array([137, 80, 78, 71]) }, controller.signal, () => {});

  const stage = body.querySelector('.ld-image-stage');
  assert.ok(stage);
  assert.equal(stage.dataset.allowPinch, 'true');
  const img = stage.querySelector('img.file-preview-media');
  assert.equal(img.src, 'blob:zoom-test');

  const pct = stage.querySelector('.ld-zoom-pct');
  const zoomIn = stage.querySelector('[aria-label="放大"]');
  const rotate = stage.querySelector('[aria-label="顺时针旋转 90°"]');
  const fit = stage.querySelector('[aria-label="适应屏幕"]');
  assert.equal(pct.textContent, '100%');

  zoomIn.dispatch('click', { stopPropagation() {} });
  assert.equal(pct.textContent, '135%');
  assert.match(img.style.transform, /scale\(1\.3500\)/);

  rotate.dispatch('click', { stopPropagation() {} });
  assert.match(img.style.transform, /rotate\(90deg\)/);

  fit.dispatch('click', { stopPropagation() {} });
  assert.equal(pct.textContent, '100%');
  assert.match(img.style.transform, /scale\(1\.0000\) rotate\(0deg\)/);

  controller.abort();
  assert.deepEqual(revoked, ['blob:zoom-test']);
});

test('terminal close-session uses an animated confirm dialog instead of window.confirm', async t => {
  const dom = await reactDom(t, 390);
  let nativeConfirmCalled = false;
  dom.window.confirm = () => { nativeConfirmCalled = true; return true; };
  const socket = new Socket();
  const { createTerminal } = await import('../frontend/terminal/store.ts');
  const { TerminalPage } = await import('../frontend/terminal/TerminalPage.tsx');
  const terminal = createTerminal(environment(socket));
  await dom.render(createElement(MemoryRouter, null, createElement(TerminalPage, { terminal })));

  const selection = { deviceId: 'mac', sessionId: 'sh-1' };
  await dom.act(async () => {
    socket.onopen();
    socket.receive({
      type: 'catalog',
      devices: [{ id: 'mac', name: 'Mac', status: 'ready', terminal: 'shell', sessions: [{ id: 'sh-1', title: 'zsh', window: '1', tab: '1' }] }],
    });
  });
  await dom.click('.session-item');
  await dom.act(async () => {
    socket.receive({ type: 'attached', ...selection });
    socket.receive({ type: 'control', ...selection, owned: true, busy: false });
  });

  await dom.click('#close-session');
  assert.equal(nativeConfirmCalled, false);
  const dialog = dom.document.querySelector('[role="alertdialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /关闭终端会话/);

  // Cancel keeps the session open
  await dom.click('[role="alertdialog"] .btn-ghost');
  assert.equal(dom.document.querySelector('[role="alertdialog"]'), null);
  assert.equal(socket.messages.some(m => m.type === 'terminal-close'), false);

  // Confirm closes the session
  await dom.click('#close-session');
  await dom.click('[role="alertdialog"] .danger-button');
  assert.equal(socket.messages.some(m => m.type === 'terminal-close'), true);
});

test('Codex mobile sidebar exposes workspace switcher and RouteTransition computes directional nav states', async t => {
  const dom = await reactDom(t, 390);
  const socket = new Socket();
  const { createWorkspace } = await import('../frontend/state/workspace.ts');
  const { WorkspaceContext } = await import('../frontend/state/context.tsx');
  const { CodexPage } = await import('../frontend/codex/CodexPage.tsx');
  const { RouteTransition } = await import('../frontend/components/RouteTransition.tsx');
  const workspace = createWorkspace(environment(socket));
  let go;
  function NavHost() {
    go = useNavigate();
    return createElement(RouteTransition, null, createElement(CodexPage));
  }
  await dom.render(
    createElement(WorkspaceContext.Provider, { value: workspace },
      createElement(MemoryRouter, { initialEntries: ['/codex'] }, createElement(NavHost))),
  );
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'catalog', devices: [] });
  });

  await dom.click('.cx-mobile-sidebar-toggle');
  const mobileNav = dom.document.querySelector('#codex-directory .cx-mobile-nav');
  assert.ok(mobileNav);
  assert.deepEqual([...mobileNav.querySelectorAll('a, span.active')].map(el => el.textContent.trim()), ['终端', 'Antigravity', 'Codex']);

  await dom.act(async () => go('/codex/mac/chat-1'));
  assert.equal(dom.document.querySelector('.ld-route-stage').dataset.nav, 'forward');
  await dom.act(async () => go('/'));
  assert.equal(dom.document.querySelector('.ld-route-stage').dataset.nav, 'back');
  await dom.act(async () => go('/terminal'));
  assert.equal(dom.document.querySelector('.ld-route-stage').dataset.nav, 'forward');
  await dom.act(async () => go('/agy'));
  assert.equal(dom.document.querySelector('.ld-route-stage').dataset.nav, 'switch');
});

test('startup splash and LoadingStatus render pulsing LinkDeck logo with unique gradient IDs', async t => {
  const indexHtml = await readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /class="startup-logo"[\s\S]*?<svg[\s\S]*?class="ld-logo-spark"/);
  const startupCss = await readFile(new URL('../frontend/startup.css', import.meta.url), 'utf8');
  const rootCss = await readFile(new URL('../frontend/root.css', import.meta.url), 'utf8');
  assert.match(startupCss, /#web-startup \.startup-logo svg[\s\S]*?ld-logo-pulse/);
  assert.match(rootCss, /@keyframes ld-logo-pulse/);
  assert.match(rootCss, /@keyframes ld-logo-twinkle/);

  const dom = await reactDom(t, 390);
  const { LoadingStatus } = await import('../frontend/components/LoadingStatus.tsx');
  await dom.render(createElement('div', null,
    createElement(LoadingStatus, { message: '正在连接…' }),
    createElement(LoadingStatus, { message: '正在加载会话…', variant: 'stage' }),
  ));

  const loaders = [...dom.document.querySelectorAll('.ld-loading-status')];
  assert.equal(loaders.length, 2);
  assert.equal(loaders[0].classList.contains('stage'), false);
  assert.equal(loaders[1].classList.contains('stage'), true);
  assert.ok(loaders[0].querySelector('.ld-loading-logo svg .ld-logo-spark'));
  assert.ok(loaders[1].querySelector('.ld-loading-logo svg .ld-logo-spark'));

  const gradientIds = [...dom.document.querySelectorAll('.ld-loading-logo linearGradient')].map(el => el.getAttribute('id'));
  assert.equal(gradientIds.length, 6);
  assert.equal(new Set(gradientIds).size, 6, 'simultaneous logo loaders must not share SVG gradient IDs');
});

test('copy and short action buttons stay single-line and mobile .tool rules never squash .copy-reply', async () => {
  const [agyCss, fileViewerCss, codexCss] = await Promise.all([
    readFile(new URL('../web/agy.css', import.meta.url), 'utf8'),
    readFile(new URL('../web/file-viewer.css', import.meta.url), 'utf8'),
    readFile(new URL('../frontend/codex/codex.css', import.meta.url), 'utf8'),
  ]);

  assert.match(agyCss, /\.tool\.copy-reply\s*\{[^}]*width:\s*auto;[^}]*white-space:\s*nowrap;/s);
  assert.match(agyCss, /\.code-btn\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.doesNotMatch(agyCss, /@media[^{]*\{[\s\S]*?\n\s*\.tool\s*\{\s*width:\s*3[26]px;/, 'mobile .tool rules must exclude .copy-reply');
  assert.match(fileViewerCss, /\.file-copy,\s*\.file-retry\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(fileViewerCss, /\.file-viewer-tabs button\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(codexCss, /\.cx-code-header button\s*\{[^}]*white-space:\s*nowrap;/s);
});

test('RouteTransition never remounts CodexPage or flashes offline/readonly when switching Codex sessions', async t => {
  const dom = await reactDom(t, 390);
  const sockets = [];
  let closed = 0;
  const env = {
    socket() {
      const next = new Socket();
      const origClose = next.close.bind(next);
      next.close = () => { closed++; origClose(); };
      sockets.push(next);
      return next;
    },
    credentials: () => [{ deviceId: 'mac', password: 'correct-horse-battery' }],
  };
  const { createWorkspace } = await import('../frontend/state/workspace.ts');
  const { WorkspaceContext } = await import('../frontend/state/context.tsx');
  const { CodexPage } = await import('../frontend/codex/CodexPage.tsx');
  const { RouteTransition } = await import('../frontend/components/RouteTransition.tsx');
  const workspace = createWorkspace(env);
  let go;
  function Host() {
    go = useNavigate();
    return createElement(RouteTransition, null,
      createElement(Routes, null,
        createElement(Route, { path: '/codex/*', element: createElement(CodexPage) }),
      ),
    );
  }
  await dom.render(
    createElement(WorkspaceContext.Provider, { value: workspace },
      createElement(MemoryRouter, { initialEntries: ['/codex/mac/chat-1'] }, createElement(Host))),
  );
  assert.equal(sockets.length, 1);
  const socket = sockets[0];
  const ops = ['activity', 'models', 'message', 'steer', 'stop', 'queue', 'dequeue'];
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'auth-result', deviceId: 'mac', ok: true });
    socket.receive({
      type: 'catalog',
      devices: [{
        id: 'mac',
        name: 'MacBook-Pro.local',
        agents: [{
          id: 'codex',
          name: 'Codex',
          detail: '已连接',
          items: [
            { id: 'chat-1', kind: 'chat', project: 'remote-ssh', projectId: 'p1', title: '线上为啥有这个词 (2)', writable: true, operations: ops, runStatus: 'idle', updatedAt: 1000 },
            { id: 'chat-2', kind: 'chat', project: 'remote-ssh', projectId: 'p1', title: '修复下手机端样式', writable: true, operations: ops, runStatus: 'idle', updatedAt: 2000 },
          ],
        }],
      }],
    });
  });

  // Switch from chat-1 to chat-2 in-place (exact flow from the user's recording)
  await dom.act(async () => go('/codex/mac/chat-2'));
  assert.equal(sockets.length, 1, 'RouteTransition must never unmount CodexPage or recreate the WebSocket');
  assert.equal(closed, 0, 'WebSocket must stay open across session switches');
  assert.equal(dom.document.querySelector('.ld-route-stage').dataset.animating, undefined, 'in-surface Codex switch must not fade the outer fixed shell');

  // Header shows the real title immediately and never flashes offline/unshared or readonly/disconnected
  assert.match(dom.document.querySelector('.cx-header-title').textContent, /修复下手机端样式/);
  assert.doesNotMatch(dom.document.body.textContent, /等待共享会话|会话尚未共享或设备已离线|连接已断开/);
  assert.equal(dom.document.querySelector('.cx-access-label').textContent, '完全访问');
  assert.match(dom.document.querySelector('.cx-composer-footnote').textContent, /正在连接会话/);

  // One continuous LoadingStatus node remains mounted across attach -> reading content
  const loadingBeforeAttach = dom.document.querySelector('.cx-content .ld-loading-status');
  assert.ok(loadingBeforeAttach);
  assert.match(loadingBeforeAttach.textContent, /正在打开 Codex 会话/);

  await dom.act(async () => {
    socket.receive({ type: 'attached', deviceId: 'mac', provider: 'codex', sessionId: 'chat-2' });
  });
  const loadingAfterAttach = dom.document.querySelector('.cx-content .ld-loading-status');
  assert.equal(loadingAfterAttach, loadingBeforeAttach, 'LoadingStatus must stay continuously mounted from attach to reading content');
  assert.match(loadingAfterAttach.textContent, /正在读取会话内容/);

  // Wait past RouteTransition's settle window to confirm nothing remounts later either
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sockets.length, 1);
  assert.equal(closed, 0);
});
