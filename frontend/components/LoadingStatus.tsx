import { useEffect, useState } from 'react';

/** Wait for a real pending state, then acknowledge longer delays without changing the request. */
export function LoadingStatus({ message, className = '' }: { message: string; className?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(timer);
  }, []);
  return <span className={`ld-loading-status ${className}`} role="status">
    <span className="ld-loading-spinner" aria-hidden="true" />
    <span>{message}{slow && <span className="ld-loading-slow">响应较慢，仍在等待。</span>}</span>
  </span>;
}
