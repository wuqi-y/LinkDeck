import { useEffect, useState } from 'react';
import type { Attachment } from './attachments.ts';

type Entry = { session: string; text: string; files: { name: string; file: File }[] };
const changed = 'linkdeck-sent-history';

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('linkdeck-sent-history', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('messages', { autoIncrement: true }).createIndex('session', 'session');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveSent(session: string, text: string, items: Attachment[]) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('messages', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      // Keep the original bytes. Upload IDs and preview URLs can expire after navigation.
      tx.objectStore('messages').add({ session, text, files: items.map(({ name, file }) => ({ name, file })) } satisfies Entry);
    });
    window.dispatchEvent(new CustomEvent(changed, { detail: session }));
  } finally { db.close(); }
}

function SavedFile({ name, file }: Entry['files'][number]) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const value = URL.createObjectURL(file);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [file]);
  return <a href={url} download={name}>{file.type.startsWith('image/') && <img src={url || undefined} alt="" style={{ maxWidth: 100, maxHeight: 80 }} />} {name}</a>;
}

export function SentHistory({ session }: { session: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let active = true;
    const read = async () => {
      try {
        const db = await database();
        const req = db.transaction('messages').objectStore('messages').index('session').getAll(session);
        db.close();
        req.onsuccess = () => { if (active) setEntries(req.result); };
        req.onerror = () => { if (active) setError(String(req.error)); };
      } catch (err) { if (active) setError(String(err)); }
    };
    void read();
    const refresh = (event: Event) => { if ((event as CustomEvent).detail === session) void read(); };
    window.addEventListener(changed, refresh);
    return () => { active = false; window.removeEventListener(changed, refresh); };
  }, [session]);
  if (error) return <small role="alert">读取本地发送记录失败：{error}</small>;
  if (!entries.length) return null;
  return <details style={{ maxHeight: '28vh', overflow: 'auto', overflowWrap: 'anywhere' }} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>本地发送记录（{entries.length}）</summary>
    {open && entries.map((entry, i) => <div key={i}><div style={{ whiteSpace: 'pre-wrap' }}>{entry.text}</div>
      {entry.files.map((file, j) => <SavedFile key={j} {...file} />)}</div>)}
  </details>;
}
