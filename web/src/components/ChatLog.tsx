import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatSession, ChatSnapshot } from '../chat/ChatSession.ts';
import type { ChatItem } from '../chat/Transcript.ts';
import { AgentAnswer } from './AgentAnswer.tsx';
import { BrandMark } from './BrandMark.tsx';
import { ChatImage } from './ChatImage.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { UserBubble } from './UserBubble.tsx';

type Props = { snapshot: ChatSnapshot; session: ChatSession; onFocusInput: () => void };

const STICK_DISTANCE_PX = 80;

function renderItem(item: ChatItem, session: ChatSession, onFocusInput: () => void): ReactNode {
  switch (item.kind) {
    case 'user':
      return <UserBubble text={item.text} />;
    case 'agent':
      return <AgentAnswer text={item.text} />;
    case 'status':
      return <p className={`status-line${item.isNotice ? ' notice-line' : ''}`}>{item.text}</p>;
    case 'image':
      return <ChatImage session={session} imageId={item.imageId} caption={item.caption} />;
    case 'question':
      return <QuestionCard item={item} session={session} onFocusInput={onFocusInput} />;
    default:
      return item satisfies never;
  }
}

export function ChatLog({ snapshot, session, onFocusInput }: Props) {
  const { transcript, placeholder } = snapshot;
  const logRef = useRef<HTMLElement>(null);
  const stickToBottom = useRef(true);
  const lastScrollTop = useRef(0);
  const [showsJump, setShowsJump] = useState(false);
  const showsWorking = transcript.showsWorkingLine;
  const showsPlaceholder = placeholder !== null && transcript.items.length === 0 && !showsWorking;

  const followLatest = useCallback(() => {
    const log = logRef.current;
    if (log && stickToBottom.current) {
      log.scrollTop = log.scrollHeight;
      lastScrollTop.current = log.scrollTop;
    }
  }, []);

  useLayoutEffect(followLatest, [followLatest, transcript.items, showsWorking, transcript.workingText]);

  useEffect(() => {
    const log = logRef.current;
    if (!log) {
      return;
    }
    const observer = new ResizeObserver(followLatest);
    observer.observe(log);
    return () => observer.disconnect();
  }, [followLatest]);

  function jumpToLatest() {
    stickToBottom.current = true;
    setShowsJump(false);
    followLatest();
  }

  return (
    <div className="chat-area">
      <section
        id="chat"
        ref={logRef}
        className="chat"
        role="log"
        aria-live="polite"
        aria-label="대화"
        onLoadCapture={followLatest}
        onScroll={(event) => {
          const log = event.currentTarget;
          const isNearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < STICK_DISTANCE_PX;
          const movedUp = log.scrollTop < lastScrollTop.current;
          lastScrollTop.current = log.scrollTop;
          stickToBottom.current = isNearBottom || (stickToBottom.current && !movedUp);
          setShowsJump(!stickToBottom.current);
        }}
      >
        {showsPlaceholder && (
          <div className={placeholder.className}>
            {placeholder.className === 'loading' ? <span className="spinner" aria-hidden="true" /> : <BrandMark />}
            <p className="placeholder-title">{placeholder.title}</p>
            {placeholder.detail && <p className="placeholder-detail">{placeholder.detail}</p>}
          </div>
        )}
        {transcript.items.map((item) => (
          <Fragment key={item.id}>{renderItem(item, session, onFocusInput)}</Fragment>
        ))}
        {showsWorking && (
          <p className="working-line" role="status">
            {transcript.workingText}
          </p>
        )}
      </section>
      {showsJump && (
        <button type="button" className="jump" onClick={jumpToLatest}>
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          맨 아래로
        </button>
      )}
    </div>
  );
}
