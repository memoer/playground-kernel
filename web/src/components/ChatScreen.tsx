import { useRef } from 'react';
import type { ApiClient } from '../api/ApiClient.ts';
import type { PermissionLevel } from '../api/schemas.ts';
import { useChatSession } from '../chat/useChatSession.ts';
import { ChatLog } from './ChatLog.tsx';
import { Composer } from './Composer.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';

type Props = { api: ApiClient; displayName: string; initialLevel: PermissionLevel | null };

export function ChatScreen({ api, displayName, initialLevel }: Props) {
  const { session, snapshot } = useChatSession(api);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { notice, connection, transcript } = snapshot;

  return (
    <div id="app-view" className="app">
      <header className="top">
        <h1 className="title">브라우저 에이전트</h1>
        <span id="who" className="who">
          {displayName}
        </span>
        {transcript.running && (
          <button
            id="cancel-run"
            type="button"
            className="ghost"
            disabled={snapshot.cancelling}
            onClick={() => void session.cancelRun()}
          >
            중단
          </button>
        )}
      </header>

      <SettingsPanel
        api={api}
        initialLevel={initialLevel}
        onNotice={(text) => session.showNotice(text)}
        onClearNotice={() => session.hideNotice()}
      />

      {notice !== null && (
        <div id="notice" className="notice" role="alert">
          <span id="notice-text">{notice.text}</span>
          {notice.action && (
            <button id="notice-action" type="button" className="ghost" onClick={notice.action.run}>
              {notice.action.label}
            </button>
          )}
        </div>
      )}
      {connection && (
        <p id="connection" className="connection" role="status">
          {connection}
        </p>
      )}

      <ChatLog snapshot={snapshot} session={session} onFocusInput={() => inputRef.current?.focus()} />
      <Composer snapshot={snapshot} session={session} inputRef={inputRef} />
    </div>
  );
}
