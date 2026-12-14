import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cached, writeCache } from '../state/conversation-cache.ts';
import { errorMessage } from '../../shared/errors.ts';
import { useAttachments } from './attachments.ts';

interface ComposerOptions {
  provider: 'codex' | 'agy';
  deviceId: string;
  sessionId: string;
  text: string;
  setText: (value: string) => void;
  canUpload: boolean;
  call: Parameters<typeof useAttachments>[0];
}

export function useComposerDraft({ provider, deviceId, sessionId, text, setText, canUpload, call }: ComposerOptions) {
  const key = useMemo(() => [provider, deviceId, sessionId, 'draft'], [provider, deviceId, sessionId]);
  const files = useAttachments(call, JSON.stringify(key), canUpload);
  const [ready, setReady] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const previous = useRef({ text: '', files: [] as File[] });
  const enabled = Boolean(deviceId && sessionId && typeof indexedDB !== 'undefined');
  const loading = enabled && ready !== key;

  useLayoutEffect(() => {
    setReady(null);
    setError('');
    if (!enabled) return;
    let active = true;
    // A routed draft (fork or unconfirmed first message) takes precedence over saved text.
    void Promise.all([cached<string>([...key, 'text']), cached<File[]>([...key, 'files'])]).then(([saved, attachments]) => {
      if (!active) return;
      previous.current = { text: saved ?? '', files: attachments ?? [] };
      if (!text && saved) setText(saved);
      if (attachments?.length) files.add(attachments);
    }).catch(reason => {
      if (active) setError('读取草稿失败：' + errorMessage(reason));
    }).finally(() => { if (active) setReady(key); });
    return () => { active = false; };
  }, [key, enabled, files.add]);

  useLayoutEffect(() => {
    if (!enabled || loading) return;
    const last = previous.current;
    const picked = files.items.map(item => item.file);
    const changed = last.files.length !== picked.length || picked.some((file, index) => file !== last.files[index]);
    if (last.text === text && !changed) return;
    previous.current = { text, files: picked };
    // Upload progress never rewrites file bytes. Clearing both parts uses one transaction.
    void writeCache(store => {
      if (last.text !== text) {
        if (text) store.put(text, [...key, 'text']);
        else store.delete([...key, 'text']);
      }
      if (changed) {
        if (picked.length) store.put(picked, [...key, 'files']);
        else store.delete([...key, 'files']);
      }
    }).catch(reason => setError('保存草稿失败：' + errorMessage(reason)));
  }, [enabled, loading, key, text, files.items]);

  // Creating a chat can navigate away before the cleared composer renders.
  async function finish(moveTo?: string) {
    if (!enabled) return;
    try {
      await writeCache(store => {
        store.delete([...key, 'text']);
        store.delete([...key, 'files']);
        if (moveTo) {
          const target = [provider, deviceId, moveTo, 'draft'];
          if (text) store.put(text, [...target, 'text']);
          if (files.items.length) store.put(files.items.map(item => item.file), [...target, 'files']);
        }
      });
    } catch (reason) { setError('更新草稿失败：' + errorMessage(reason)); }
  }

  return { ...files, finish, loading, notice: error || files.notice };
}
