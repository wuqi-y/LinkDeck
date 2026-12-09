import { useEffect, useId, useState } from 'react';

function LogoMark() {
  const id = 'ld-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const tile = `${id}-tile`, bridge = `${id}-bridge`, spark = `${id}-spark`;
  return (
    <span className="ld-loading-logo" aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        <defs>
          <linearGradient id={tile} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#132e35" />
            <stop offset="1" stopColor="#0b1622" />
          </linearGradient>
          <linearGradient id={bridge} x1="18" y1="32" x2="46" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#34d399" />
            <stop offset="0.5" stopColor="#e6fff8" />
            <stop offset="1" stopColor="#38bdf8" />
          </linearGradient>
          <linearGradient id={spark} x1="36" y1="23" x2="54" y2="41" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#7dd3fc" />
            <stop offset="1" stopColor="#38bdf8" />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="62" height="62" rx="15" fill={`url(#${tile})`} stroke="#2f6c68" strokeWidth="2" />
        <path className="ld-logo-bridge" d="M19 26C24 14 40 14 45 25" fill="none" stroke={`url(#${bridge})`} strokeWidth="3.2" strokeLinecap="round" />
        <circle className="ld-logo-node" cx="32" cy="17.5" r="2.7" fill="#e6fff8" />
        <path className="ld-logo-prompt" d="M12.5 27.5l8 6.5-8 6.5" fill="none" stroke="#34d399" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="20" y="45" width="24" height="3.2" rx="1.6" fill={`url(#${bridge})`} opacity="0.9" />
        <path className="ld-logo-spark" d="M45.5 24l2.4 6.6L54.5 33l-6.6 2.4-2.4 6.6-2.4-6.6-6.6-2.4 6.6-2.4z" fill={`url(#${spark})`} />
      </svg>
    </span>
  );
}

/** Wait for a real pending state, then acknowledge longer delays without changing the request. */
export function LoadingStatus({ message, className = '', variant = 'inline' }: { message: string; className?: string; variant?: 'inline' | 'stage' }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  const classes = ['ld-loading-status', variant === 'stage' ? 'stage' : '', className].filter(Boolean).join(' ');
  return <span className={classes} role="status">
    <LogoMark />
    <span className="ld-loading-text">{message}{slow && <span className="ld-loading-slow">响应较慢，仍在等待。</span>}</span>
  </span>;
}
