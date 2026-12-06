import { readPreference } from '../ui/preferences.ts';

export const DESKTOP_SIDEBAR_RAIL = 80;
export const DESKTOP_SIDEBAR_DEFAULT = 228;
export const DESKTOP_SIDEBAR_MIN = 180;
export const DESKTOP_SIDEBAR_MAX = 340;
/** Dragging narrower than this folds the sidebar back to the icon rail. */
export const DESKTOP_SIDEBAR_COLLAPSE_AT = 136;
export const DESKTOP_SIDEBAR_WIDTH_KEY = 'remote-ssh-client-sidebar-width';
export const DESKTOP_SIDEBAR_COLLAPSED_KEY = 'remote-ssh-client-sidebar-collapsed-v2';

export function desktopSidebarMax(viewport: number) {
  return Math.max(DESKTOP_SIDEBAR_MIN, Math.min(DESKTOP_SIDEBAR_MAX, Math.round(viewport * 0.42)));
}

export function resolveDesktopSidebarDrag(raw: number, max: number) {
  if (raw < DESKTOP_SIDEBAR_COLLAPSE_AT) return { collapsed: true as const, width: null };
  return { collapsed: false as const, width: Math.round(Math.min(max, Math.max(DESKTOP_SIDEBAR_MIN, raw))) };
}

export function readDesktopSidebarWidth() {
  const value = Number(readPreference(DESKTOP_SIDEBAR_WIDTH_KEY));
  return Number.isFinite(value) && value >= DESKTOP_SIDEBAR_MIN && value <= DESKTOP_SIDEBAR_MAX ? value : null;
}

export function readDesktopSidebarCollapsed() {
  return readPreference(DESKTOP_SIDEBAR_COLLAPSED_KEY, '1') !== '0';
}
