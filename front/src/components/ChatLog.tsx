import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ChatSession, ChatSnapshot } from '../chat/ChatSession.ts';
import type { ChatItem } from '../chat/Transcript.ts';
import { ChatImage } from './ChatImage.tsx';
import { QuestionCard } from './QuestionCard.tsx';

type Props = { snapshot: ChatSnapshot; session: ChatSession; onFocusInput: () => void };

const STICK_DISTANCE_PX = 80;

function renderItem(item: ChatItem, session: ChatSession, onFocusInput: () => void): ReactNode {
  switch (item.kind) {
    case 'user':
      return <div className="bubble user">{item.text}</div>;
    case 'agent':
      return <div className="bubble agent">{item.text}</div>;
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
  const showsWorking = transcript.showsWorkingLine;
  const showsPlaceholder = placeholder !== null && transcript.items.length === 0 && !showsWorking;

  useLayoutEffect(() => {
    const log = logRef.current;
    if (log && stickToBottom.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [transcript.items, showsWorking, transcript.workingText]);

  return (
    <section
      id="chat"
      ref={logRef}
      className="chat"
      role="log"
      aria-live="polite"
      aria-label="대화"
      onScroll={(event) => {
        const log = event.currentTarget;
        stickToBottom.current = log.scrollHeight - log.scrollTop - log.clientHeight < STICK_DISTANCE_PX;
      }}
    >
      {showsPlaceholder && <p className={placeholder.className}>{placeholder.text}</p>}
      {transcript.items.map((item) => (
        <Fragment key={item.id}>{renderItem(item, session, onFocusInput)}</Fragment>
      ))}
      {showsWorking && (
        <p className="working-line" role="status">
          {transcript.workingText}
        </p>
      )}
    </section>
  );
}
