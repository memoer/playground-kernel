import { useRef } from 'react';
import type { ApiClient } from '../api/ApiClient.ts';
import type { PermissionLevel } from '../api/schemas.ts';
import { useChatSession } from '../chat/useChatSession.ts';
import { BrandMark } from './BrandMark.tsx';
import { ChatLog } from './ChatLog.tsx';
import { Composer } from './Composer.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';

type Props = { api: ApiClient; displayName: string; initialLevel: PermissionLevel | null };

export function ChatScreen({ api, displayName, initialLevel }: Props) {
  const { session, snapshot } = useChatSession(api);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { notice, connection } = snapshot;

  return (
    <div id="app-view" className="app">
      <header className="top">
        <BrandMark />
        <h1 className="title">브라우저 에이전트</h1>
        <span id="who" className="who">
          {displayName}
        </span>
        <SettingsPanel
          api={api}
          initialLevel={initialLevel}
          onNotice={(text) => session.showNotice(text)}
          onSuccess={(text) => session.showSuccess(text)}
          onClearNotice={() => session.hideNotice()}
        />
      </header>

      {notice !== null && (
        <div id="notice" className={`notice ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <span id="notice-text" className="notice-text">
            {notice.text}
          </span>
          {notice.action && (
            <button id="notice-action" type="button" className="ghost" onClick={notice.action.run}>
              {notice.action.label}
            </button>
          )}
          <button type="button" className="icon-button" aria-label="알림 닫기" onClick={() => session.hideNotice()}>
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
      {connection && (
        <p id="connection" className="connection" role="status">
          <span className="spinner" aria-hidden="true" />
          {connection}
        </p>
      )}

      <ChatLog snapshot={snapshot} session={session} onFocusInput={() => inputRef.current?.focus()} />
      <Composer snapshot={snapshot} session={session} inputRef={inputRef} />
    </div>
  );
}
