import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../shared/errors.ts';

export function useClipboard() {
  const [copied, setCopied] = useState(''), [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async (value: string, label = '已复制') => {
    setError(''); setCopied('');
    try {
      if (!navigator.clipboard) throw new Error('浏览器不允许访问剪贴板，请手动选择文本复制');
      await navigator.clipboard.writeText(value);
      if (mounted.current) setCopied(label);
    } catch (error) { if (mounted.current) setError(errorMessage(error)); }
  };
  return { copy, copied, error };
}
