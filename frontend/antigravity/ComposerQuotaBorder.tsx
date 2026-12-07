import { useLayoutEffect, useState, type RefObject } from 'react';
import type { ModelQuota } from '../renderers/agy-usage.ts';

const FALLBACK_SIZE = { width: 320, height: 88 };

export function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  return [
    `M ${x + radius} ${y}`,
    `A ${radius} ${radius} 0 0 0 ${x} ${y + radius}`,
    `V ${y + h - radius}`,
    `A ${radius} ${radius} 0 0 0 ${x + radius} ${y + h}`,
    `H ${x + w - radius}`,
    `A ${radius} ${radius} 0 0 0 ${x + w} ${y + h - radius}`,
    `V ${y + radius}`,
    `A ${radius} ${radius} 0 0 0 ${x + w - radius} ${y}`,
    `H ${x + radius}`,
  ].join(' ');
}

function arcDashProps(fraction: number) {
  const pct = Number((Math.max(0, Math.min(1, fraction)) * 100).toFixed(2));
  if (pct >= 100) return { pathLength: 100 };
  return {
    pathLength: 100,
    strokeDasharray: `${pct} 100`,
    strokeDashoffset: 0,
  };
}

function measureBox(el: HTMLElement | null) {
  if (!el) return FALLBACK_SIZE;
  const width = el.offsetWidth || FALLBACK_SIZE.width;
  const height = el.offsetHeight || FALLBACK_SIZE.height;
  return { width, height };
}

export function ComposerQuotaBorder({
  containerRef,
  quota,
}: {
  containerRef: RefObject<HTMLElement | null>;
  quota: ModelQuota | null;
}) {
  const [size, setSize] = useState(FALLBACK_SIZE);

  useLayoutEffect(() => {
    if (!quota) return;
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = measureBox(el);
      setSize(prev => (prev.width === next.width && prev.height === next.height ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const box = entries[0]?.borderBoxSize?.[0];
      const next = box && box.inlineSize > 0 && box.blockSize > 0
        ? { width: Math.round(box.inlineSize), height: Math.round(box.blockSize) }
        : measureBox(el);
      setSize(prev => (prev.width === next.width && prev.height === next.height ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef, Boolean(quota)]);

  if (!quota) return null;

  const { width: w, height: h } = size;
  const outerW = Math.max(0, w - 2);
  const outerH = Math.max(0, h - 2);
  const outerR = Math.max(0, Math.min(17, outerW / 2, outerH / 2));

  const innerInset = 4;
  const innerW = Math.max(0, w - 8);
  const innerH = Math.max(0, h - 8);
  const innerR = Math.max(0, Math.min(14, innerW / 2, innerH / 2));

  const outerPath = quota.weekly !== null && quota.weekly > 0 ? roundedRectPath(1, 1, outerW, outerH, outerR) : '';
  const weeklyDash = quota.weekly !== null && quota.weekly > 0 ? arcDashProps(quota.weekly) : null;

  const innerPath = quota.fiveHour !== null && quota.fiveHour > 0 ? roundedRectPath(innerInset, innerInset, innerW, innerH, innerR) : '';
  const fiveHourDash = quota.fiveHour !== null && quota.fiveHour > 0 ? arcDashProps(quota.fiveHour) : null;

  return (
    <svg
      className="compose-quota-ring"
      viewBox={`0 0 ${w} ${h}`}
      aria-hidden="true"
      data-group={quota.groupName}
      data-weekly={quota.weekly !== null ? String(Math.round(quota.weekly * 100)) : undefined}
      data-5h={quota.fiveHour !== null ? String(Math.round(quota.fiveHour * 100)) : undefined}
    >
      {outerPath && weeklyDash && (
        <>
          <path className="quota-glow quota-glow-weekly" d={outerPath} {...weeklyDash} />
          <path className="quota-arc quota-arc-weekly" d={outerPath} {...weeklyDash} />
        </>
      )}
      {innerPath && fiveHourDash && (
        <>
          <path className="quota-glow quota-glow-5h" d={innerPath} {...fiveHourDash} />
          <path className="quota-arc quota-arc-5h" d={innerPath} {...fiveHourDash} />
        </>
      )}
    </svg>
  );
}
