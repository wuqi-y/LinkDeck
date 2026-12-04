import { useEffect } from 'react';
import type { Channel } from '../state/channel.ts';

export function useChannel(channel: Channel) {
  useEffect(() => {
    const hide = () => channel.stop();
    const show = (event: PageTransitionEvent) => { if (event.persisted) channel.start(); };
    const online = () => channel.reconnect();
    channel.start();
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show); window.addEventListener('online', online);
    return () => {
      window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); window.removeEventListener('online', online);
      channel.stop();
    };
  }, [channel]);
}
