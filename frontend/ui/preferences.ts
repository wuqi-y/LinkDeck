import { useEffect, useRef, useState } from 'react';
import { suppressThemeTransitions } from './viewport.ts';
export function replayAnimation(element: HTMLElement, className: string) {
  element.classList.remove(className);
  // Force layout so repeated clicks restart the existing CSS animation.
  void element.offsetWidth;
  element.classList.add(className);
}
export function readPreference(key: string, fallback = '') {
  try { return localStorage.getItem(key) ?? fallback; }
  catch { return fallback; } // Private browsing can deny storage; the current page remains usable.
}
export function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); }
  catch (error) { console.warn('无法保存界面偏好', error); }
}
export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query), update = () => setMatches(media.matches);
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}
export function useTheme(lightColor: string, darkColor: string) {
  const [theme, setTheme] = useState(() => readPreference('remote-ssh-theme', 'dark'));
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) suppressThemeTransitions();
    mounted.current = true;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? lightColor : darkColor);
    writePreference('remote-ssh-theme', theme);
    window.dispatchEvent(new Event('agy-theme'));
  }, [theme, lightColor, darkColor]);
  return { theme, toggle: () => setTheme(value => value === 'light' ? 'dark' : 'light') };
}
