import { useEffect, useRef, useState, type KeyboardEvent, type RefObject, type SubmitEvent } from 'react';
import { ChatSession, type ChatSnapshot } from '../chat/ChatSession.ts';

type Props = { snapshot: ChatSnapshot; session: ChatSession; inputRef: RefObject<HTMLTextAreaElement | null> };

export function Composer({ snapshot, session, inputRef }: Props) {
  const [text, setText] = useState('');
  const { hint, placeholder, blocked } = ChatSession.MODES[snapshot.mode];
  const { running } = snapshot.transcript;
  const wasBlocked = useRef(blocked);

  useEffect(() => {
    const nothingFocused = document.activeElement === document.body;
    const hasKeyboard = window.matchMedia('(pointer: fine)').matches;
    if (wasBlocked.current && !blocked && nothingFocused && hasKeyboard) {
      inputRef.current?.focus();
    }
    wasBlocked.current = blocked;
  }, [blocked, inputRef]);

  async function submit() {
    if (await session.send(text)) {
      setText('');
    }
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    submit().catch(console.error);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit().catch(console.error);
    }
  }

  return (
    <form id="composer" className="composer" onSubmit={onSubmit}>
      <div className="composer-status">
        <p id="composer-hint" className="hint" role="status" hidden={!hint}>
          {hint}
        </p>
        {running && (
          <button
            id="cancel-run"
            type="button"
            className="ghost stop"
            disabled={snapshot.cancelling}
            onClick={() => void session.cancelRun()}
          >
            <span className={snapshot.cancelling ? 'spinner' : 'stop-icon'} aria-hidden="true" />
            중단
          </button>
        )}
      </div>
      <div className={`composer-box${blocked ? ' blocked' : ''}`}>
        <label htmlFor="message" className="visually-hidden">
          메시지
        </label>
        <textarea
          id="message"
          ref={inputRef}
          rows={1}
          maxLength={4000}
          placeholder={placeholder}
          aria-describedby="composer-hint"
          disabled={blocked}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button id="send" type="submit" className="primary send" disabled={snapshot.sending || blocked}>
          {snapshot.sending ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M10 16V4M4.5 9.5 10 4l5.5 5.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          )}
          <span className="visually-hidden">보내기</span>
        </button>
      </div>
    </form>
  );
}
