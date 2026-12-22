import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ApiClient } from '../api/ApiClient.ts';
import { ChatSession, type ChatSnapshot } from './ChatSession.ts';

export function useChatSession(api: ApiClient): { session: ChatSession; snapshot: ChatSnapshot } {
  const [session] = useState(() => new ChatSession(api));
  useEffect(() => {
    session.start();
    return () => session.dispose();
  }, [session]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return { session, snapshot };
}
