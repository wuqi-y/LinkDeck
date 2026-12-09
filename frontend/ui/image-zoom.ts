const MIN_SCALE = 0.5;
const MAX_SCALE = 6;
const DOUBLE_TAP_SCALE = 2.5;
const DISMISS_DISTANCE = 96;

interface ZoomOptions {
  signal: AbortSignal;
  onDismiss?: () => void;
}

function createZoomIcon(paths: string) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths.split('|')) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * Turns a previewed image into an app-grade interactive lightbox:
 * - Two-finger pinch-to-zoom anchored at the pinch midpoint
 * - Double-tap / double-click toggle between 1x and 2.5x at tap point
 * - Single-finger / mouse pan when zoomed, with smooth edge clamping
 * - Swipe-down to dismiss at 1x on touch screens
 * - Mouse wheel / trackpad pinch zoom centered on cursor
 * - Floating frosted toolbar (zoom -, %, zoom +, rotate 90°, fit)
 */
export function mountImageZoom(
  body: HTMLElement,
  img: HTMLImageElement,
  { signal, onDismiss }: ZoomOptions,
) {
  const stage = document.createElement('div');
  stage.className = 'ld-image-stage';
  stage.dataset.allowPinch = 'true';
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', '图片缩放预览区，支持双指捏合、双击放大与拖动');

  const viewport = document.createElement('div');
  viewport.className = 'ld-image-viewport';
  viewport.append(img);

  const hint = document.createElement('div');
  hint.className = 'ld-zoom-hint';
  hint.setAttribute('aria-live', 'polite');

  const controls = document.createElement('div');
  controls.className = 'ld-zoom-controls';
  controls.setAttribute('role', 'toolbar');
  controls.setAttribute('aria-label', '图片缩放控制');

  const makeBtn = (label: string, content: Node | string, cls = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls ? `ld-zoom-btn ${cls}` : 'ld-zoom-btn';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    if (typeof content === 'string') btn.textContent = content;
    else btn.append(content);
    return btn;
  };

  const outBtn = makeBtn('缩小', createZoomIcon('M5 12h14'));
  const pctBtn = makeBtn('重置为 100%', '100%', 'ld-zoom-pct');
  const inBtn = makeBtn('放大', createZoomIcon('M12 5v14|M5 12h14'));
  const sep = document.createElement('span');
  sep.className = 'ld-zoom-sep';
  sep.setAttribute('aria-hidden', 'true');
  const rotateBtn = makeBtn('顺时针旋转 90°', createZoomIcon('M21 12a9 9 0 1 1-2.64-6.36|M21 3v6h-6'));
  const resetBtn = makeBtn('适应屏幕', createZoomIcon('M4 9V4h5|M20 9V4h-5|M4 15v5h5|M20 15v5h-5'));

  controls.append(outBtn, pctBtn, inBtn, sep, rotateBtn, resetBtn);
  stage.append(viewport, hint, controls);
  body.replaceChildren(stage);

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let rotation = 0;
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  let animateTimer: ReturnType<typeof setTimeout> | undefined;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;

  const showHint = (text: string) => {
    hint.textContent = text;
    hint.classList.add('visible');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hint.classList.remove('visible'), 1200);
  };

  const clampPan = (nextScale: number, nextTx: number, nextTy: number) => {
    if (nextScale <= 1.01) return { x: 0, y: 0 };
    const stageRect = stage.getBoundingClientRect?.();
    if (!stageRect || !stageRect.width || !stageRect.height) return { x: nextTx, y: nextTy };
    const baseW = img.offsetWidth || stageRect.width;
    const baseH = img.offsetHeight || stageRect.height;
    const rotated = rotation % 180 !== 0;
    const contentW = (rotated ? baseH : baseW) * nextScale;
    const contentH = (rotated ? baseW : baseH) * nextScale;
    const maxX = Math.max(0, (contentW - stageRect.width) / 2 + 24);
    const maxY = Math.max(0, (contentH - stageRect.height) / 2 + 24);
    return {
      x: Math.max(-maxX, Math.min(maxX, nextTx)),
      y: Math.max(-maxY, Math.min(maxY, nextTy)),
    };
  };

  const applyTransform = (animate = false, dismissProgress = 0) => {
    clearTimeout(animateTimer);
    if (animate) {
      stage.classList.add('is-animating');
      animateTimer = setTimeout(() => stage.classList.remove('is-animating'), 260);
    } else {
      stage.classList.remove('is-animating');
    }
    const visualScale = dismissProgress > 0 ? Math.max(0.82, scale * (1 - dismissProgress * 0.16)) : scale;
    img.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${visualScale.toFixed(4)}) rotate(${rotation}deg)`;
    stage.style.backgroundColor = dismissProgress > 0 ? `rgba(10, 13, 18, ${(1 - dismissProgress * 0.65).toFixed(2)})` : '';
    stage.classList.toggle('is-zoomed', scale > 1.01);
    const pct = Math.round(scale * 100);
    pctBtn.textContent = `${pct}%`;
    outBtn.disabled = scale <= MIN_SCALE + 0.01;
    inBtn.disabled = scale >= MAX_SCALE - 0.01;
  };

  const zoomAround = (targetScale: number, clientX?: number, clientY?: number, animate = false) => {
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, targetScale));
    const rect = stage.getBoundingClientRect?.();
    if (rect && rect.width && rect.height && clientX !== undefined && clientY !== undefined && scale > 0) {
      const cx = clientX - (rect.left + rect.width / 2);
      const cy = clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / scale;
      tx = cx - (cx - tx) * ratio;
      ty = cy - (cy - ty) * ratio;
    }
    scale = nextScale;
    const clamped = clampPan(scale, tx, ty);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(animate);
    showHint(`${Math.round(scale * 100)}%`);
  };

  const resetView = (resetRotation = false) => {
    scale = 1;
    tx = 0;
    ty = 0;
    if (resetRotation) rotation = 0;
    applyTransform(true);
    showHint(resetRotation ? '已适应屏幕' : '100%');
  };

  outBtn.addEventListener('click', event => {
    event.stopPropagation();
    zoomAround(scale / 1.35, undefined, undefined, true);
  });
  inBtn.addEventListener('click', event => {
    event.stopPropagation();
    zoomAround(scale * 1.35, undefined, undefined, true);
  });
  pctBtn.addEventListener('click', event => {
    event.stopPropagation();
    resetView(false);
  });
  rotateBtn.addEventListener('click', event => {
    event.stopPropagation();
    rotation = (rotation + 90) % 360;
    const clamped = clampPan(scale, tx, ty);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(true);
    showHint(`旋转 ${rotation}°`);
  });
  resetBtn.addEventListener('click', event => {
    event.stopPropagation();
    resetView(true);
  });

function insideControls(target: EventTarget | null) {
  const el = target as { closest?: (selector: string) => Element | null } | null;
  return Boolean(typeof el?.closest === 'function' && el.closest('.ld-zoom-controls'));
}

  // Wheel / trackpad pinch zoom
  const onWheel = (event: WheelEvent) => {
    if (insideControls(event.target)) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.008 : 0.0022));
    zoomAround(scale * factor, event.clientX, event.clientY, false);
  };

  // Multi-touch pinch + pan + double-tap + swipe-down-to-close
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchLastMidX = 0;
  let pinchLastMidY = 0;
  let dragActive = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginTx = 0;
  let dragOriginTy = 0;
  let moved = false;
  let dismissMode = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const touchDistance = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const touchMidpoint = (a: Touch, b: Touch) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

  const onTouchStart = (event: TouchEvent) => {
    if (insideControls(event.target)) return;
    stage.classList.remove('is-animating');
    if (event.touches.length === 2) {
      event.preventDefault();
      dragActive = false;
      dismissMode = false;
      moved = true;
      pinchStartDist = Math.max(10, touchDistance(event.touches[0], event.touches[1]));
      pinchStartScale = scale;
      const mid = touchMidpoint(event.touches[0], event.touches[1]);
      pinchLastMidX = mid.x;
      pinchLastMidY = mid.y;
      return;
    }
    if (event.touches.length === 1) {
      const t = event.touches[0];
      dragActive = true;
      dismissMode = false;
      moved = false;
      dragStartX = t.clientX;
      dragStartY = t.clientY;
      dragOriginTx = tx;
      dragOriginTy = ty;
    }
  };

  const onTouchMove = (event: TouchEvent) => {
    if (insideControls(event.target)) return;
    if (event.touches.length === 2 && pinchStartDist > 0) {
      event.preventDefault();
      const dist = touchDistance(event.touches[0], event.touches[1]);
      const mid = touchMidpoint(event.touches[0], event.touches[1]);
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, pinchStartScale * (dist / pinchStartDist)));
      const rect = stage.getBoundingClientRect?.();
      if (rect && rect.width && rect.height && scale > 0) {
        const cx = mid.x - (rect.left + rect.width / 2);
        const cy = mid.y - (rect.top + rect.height / 2);
        const ratio = nextScale / scale;
        tx = cx - (cx - tx) * ratio + (mid.x - pinchLastMidX);
        ty = cy - (cy - ty) * ratio + (mid.y - pinchLastMidY);
      }
      scale = nextScale;
      pinchLastMidX = mid.x;
      pinchLastMidY = mid.y;
      applyTransform(false);
      showHint(`${Math.round(scale * 100)}%`);
      return;
    }
    if (event.touches.length === 1 && dragActive) {
      const t = event.touches[0];
      const dx = t.clientX - dragStartX;
      const dy = t.clientY - dragStartY;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (scale > 1.01) {
        event.preventDefault();
        stage.classList.add('is-dragging');
        tx = dragOriginTx + dx;
        ty = dragOriginTy + dy;
        applyTransform(false);
      } else if (onDismiss && dy > 10 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        event.preventDefault();
        dismissMode = true;
        tx = dx * 0.35;
        ty = dy;
        applyTransform(false, Math.min(1, dy / 220));
      }
    }
  };

  const onTouchEnd = (event: TouchEvent) => {
    if (insideControls(event.target)) return;
    stage.classList.remove('is-dragging');
    if (event.touches.length < 2) pinchStartDist = 0;

    if (dismissMode && event.touches.length === 0) {
      const pull = ty;
      dismissMode = false;
      dragActive = false;
      if (pull >= DISMISS_DISTANCE) {
        onDismiss?.();
        return;
      }
      tx = 0;
      ty = 0;
      applyTransform(true, 0);
      return;
    }

    if (event.touches.length === 0) {
      const wasTap = dragActive && !moved;
      dragActive = false;
      if (scale < 1) {
        scale = 1;
        tx = 0;
        ty = 0;
        applyTransform(true);
      } else {
        const clamped = clampPan(scale, tx, ty);
        if (clamped.x !== tx || clamped.y !== ty) {
          tx = clamped.x;
          ty = clamped.y;
          applyTransform(true);
        }
      }

      if (wasTap) {
        const now = Date.now();
        const changed = event.changedTouches[0];
        const tapX = changed?.clientX ?? dragStartX;
        const tapY = changed?.clientY ?? dragStartY;
        if (now - lastTapAt < 290 && Math.hypot(tapX - lastTapX, tapY - lastTapY) < 42) {
          clearTimeout(tapTimer);
          lastTapAt = 0;
          if (scale <= 1.05) zoomAround(DOUBLE_TAP_SCALE, tapX, tapY, true);
          else resetView(false);
        } else {
          lastTapAt = now;
          lastTapX = tapX;
          lastTapY = tapY;
          clearTimeout(tapTimer);
          tapTimer = setTimeout(() => {
            stage.classList.toggle('controls-hidden');
          }, 280);
        }
      }
    }
  };

  // Mouse drag & double-click for desktop
  let mouseDown = false;
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.button !== 0) return;
    if (insideControls(event.target)) return;
    mouseDown = true;
    moved = false;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragOriginTx = tx;
    dragOriginTy = ty;
    stage.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!mouseDown || event.pointerType === 'touch') return;
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (scale <= 1.01) return;
    stage.classList.add('is-dragging');
    tx = dragOriginTx + dx;
    ty = dragOriginTy + dy;
    applyTransform(false);
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!mouseDown || event.pointerType === 'touch') return;
    mouseDown = false;
    stage.classList.remove('is-dragging');
    const clamped = clampPan(scale, tx, ty);
    if (clamped.x !== tx || clamped.y !== ty) {
      tx = clamped.x;
      ty = clamped.y;
      applyTransform(true);
    }
  };

  const onDblClick = (event: MouseEvent) => {
    if (insideControls(event.target)) return;
    if (scale <= 1.05) zoomAround(DOUBLE_TAP_SCALE, event.clientX, event.clientY, true);
    else resetView(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (stage.isConnected === false) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomAround(scale * 1.3, undefined, undefined, true);
    } else if (event.key === '-') {
      event.preventDefault();
      zoomAround(scale / 1.3, undefined, undefined, true);
    } else if (event.key === '0') {
      event.preventDefault();
      resetView(true);
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      rotation = (rotation + 90) % 360;
      applyTransform(true);
      showHint(`旋转 ${rotation}°`);
    }
  };

  const onResize = () => {
    const clamped = clampPan(scale, tx, ty);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(false);
  };

  const onGesture = (event: Event) => event.preventDefault();
  const win = typeof window !== 'undefined' ? window : undefined;

  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('touchstart', onTouchStart, { passive: false });
  stage.addEventListener('touchmove', onTouchMove, { passive: false });
  stage.addEventListener('touchend', onTouchEnd, { passive: true });
  stage.addEventListener('touchcancel', onTouchEnd, { passive: true });
  stage.addEventListener('gesturestart', onGesture, { passive: false });
  stage.addEventListener('gesturechange', onGesture, { passive: false });
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('dblclick', onDblClick);
  document.addEventListener?.('keydown', onKeyDown);
  win?.addEventListener?.('resize', onResize);

  applyTransform(false);
  showHint('双击放大 · 支持双指缩放与拖动');

  signal.addEventListener('abort', () => {
    clearTimeout(hintTimer);
    clearTimeout(animateTimer);
    clearTimeout(tapTimer);
    stage.removeEventListener('wheel', onWheel);
    stage.removeEventListener('touchstart', onTouchStart);
    stage.removeEventListener('touchmove', onTouchMove);
    stage.removeEventListener('touchend', onTouchEnd);
    stage.removeEventListener('touchcancel', onTouchEnd);
    stage.removeEventListener('gesturestart', onGesture);
    stage.removeEventListener('gesturechange', onGesture);
    stage.removeEventListener('pointerdown', onPointerDown);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerup', onPointerUp);
    stage.removeEventListener('pointercancel', onPointerUp);
    stage.removeEventListener('dblclick', onDblClick);
    document.removeEventListener?.('keydown', onKeyDown);
    win?.removeEventListener?.('resize', onResize);
  }, { once: true });
}
