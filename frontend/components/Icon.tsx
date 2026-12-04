import type { CSSProperties } from 'react';

const paths = {
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  sidebar: 'M9 4v16M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  panel: 'M15 4v16M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  folder: 'M3 8h18M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  search: 'm16 16 5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z',
  compose: 'M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M16 3a2.1 2.1 0 0 1 3 3l-9 9-4 1 1-4Z',
  plus: 'M12 4v16M4 12h16',
  chevron: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  copy: 'M8 8V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
  check: 'm5 12 4 4L19 6',
  close: 'm6 6 12 12M6 18 18 6',
  terminal: 'm5 6 6 6-6 6m8 0h6',
  orbit: 'M12 3a9 9 0 1 0 9 9M12 7a5 5 0 1 0 5 5m-5-9 5 5-5 5',
  settings: 'M9 4 10 2h4l1 2 3 2 2 1 2 4-1 2-1 3-1 2-4 2-2-1-3-1-2-1-2-4 1-2 1-3Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  moon: 'M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z',
  logout: 'M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4m7-13 5 5-5 5M9 12h12',
  sliders: 'M4 7h7m5 0h4M4 17h2m5 0h9M16 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  file: 'M14 3H5v18h14V8Zm0 0v5h5M8 13h8m-8 4h5',
  command: 'm8 8-4 4 4 4m8-8 4 4-4 4',
  codex: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 4a6 6 0 0 1 6 6h-2.5a3.5 3.5 0 0 0-7 0H6a6 6 0 0 1 6-6Zm0 12a6 6 0 0 1-5.66-4h2.7a3.5 3.5 0 0 0 5.92 0h2.7A6 6 0 0 1 12 18Z',
  diff: 'M12 5v6m-3-3h6M9 17h6M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z',
  branch: 'M6 3v12m0 0a3 3 0 1 0 3 3 3 3 0 0 0-3-3Zm12-9a3 3 0 1 0-3 3 3 3 0 0 0 3-3Zm-3 3c0 3.5-2.5 5-9 5',
  trash: 'M5 7h14M9 7V5h6v2M7 7l1 13h8l1-13',
  steer: 'M5 5v6a3 3 0 0 0 3 3h11m-4-4 4 4-4 4',
  sparkle: 'm12 3 1.8 4.8L18.5 9.5l-4.7 1.7L12 16l-1.8-4.8L5.5 9.5l4.7-1.7L12 3Z',
  queue: 'M4 6h16M4 11h12M4 16h8m5-1v5m-2.5-2.5H20',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm3 11 3.5-4.5 2.5 3 2-2.5 3 4',
  globe: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 0c2.8 2.8 4 6.3 4 10s-1.2 7.2-4 10c-2.8-2.8-4-6.3-4-10s1.2-7.2 4-10ZM2.5 12h19',
  compact: 'M4 8h16M4 16h16M12 3v3m-2.5-1.5L12 7l2.5-2.5M12 21v-3m-2.5 1.5L12 17l2.5 2.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
} as const;

export function Icon({ name, size = 20, style, className }: { name: keyof typeof paths; size?: number; style?: CSSProperties; className?: string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style} className={className}><path d={paths[name]} /></svg>;
}
