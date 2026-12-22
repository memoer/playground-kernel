import { useRef, useState } from 'react';
import { Unauthorized } from '../api/ApiClient.ts';
import type { Question } from '../api/schemas.ts';
import type { ChatSession } from '../chat/ChatSession.ts';
import type { ChatItem } from '../chat/Transcript.ts';
import { UserBubble } from './UserBubble.tsx';

type QuestionItem = Extract<ChatItem, { kind: 'question' }>;
type Props = { item: QuestionItem; session: ChatSession; onFocusInput: () => void };

const CLOSED_TEXT = { expired: '시간이 지나 닫혔어요', cancelled: '취소되었어요' };

function failureText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function optionClass(option: Question['options'][number]): string {
  if (option.recommended) {
    return 'option recommended';
  }
  const decliningIds = ['reject', 'no', 'discard', 'cancel'];
  return decliningIds.includes(option.id) ? 'option declining' : 'option';
}

export function QuestionCard({ item, session, onFocusInput }: Props) {
  const { question, closed } = item;
  if (closed === null) {
    return <OpenCard question={question} session={session} onFocusInput={onFocusInput} />;
  }

  const chosenOption = question.options.find((option) => option.id === closed.optionId);
  const chosen =
    closed.status === 'answered' ? `선택: ${chosenOption?.label ?? closed.optionId ?? ''}` : CLOSED_TEXT[closed.status];
  return (
    <>
      <section className="card closed" data-question-id={question.id}>
        <p className="card-text">{question.text}</p>
        <p className={`chosen ${closed.status}`}>{chosen}</p>
      </section>
      {closed.text !== undefined && <UserBubble text={closed.text} />}
    </>
  );
}

type OpenProps = { question: Question; session: ChatSession; onFocusInput: () => void };

function OpenCard({ question, session, onFocusInput }: OpenProps) {
  const isLive = question.kind === 'use_live_view';
  const [pendingId, setPendingId] = useState<string | null>(null);
  const busy = pendingId !== null;
  const busyRef = useRef(false);
  const [text, setText] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [liveUrl, setLiveUrl] = useState<string | null>(null);

  async function choose(optionId: string) {
    if (question.kind === 'ask_user' && optionId === 'text') {
      onFocusInput();
      return;
    }
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setPendingId(optionId);
    let outcome = 'retry';
    try {
      outcome = await session.answer(question, optionId, text.trim());
    } catch (error) {
      console.error(error);
      session.showNotice('답을 보내지 못했어요.');
    }
    if (outcome === 'retry') {
      busyRef.current = false;
      setPendingId(null);
    }
  }

  async function openLoginTab() {
    const tab = window.open('', '_blank');
    if (!tab) {
      session.showNotice('새 창이 막혔어요. 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
      return;
    }

    tab.opener = null;
    setLinkBusy(true);
    try {
      tab.location.href = await session.fetchLink(question);
    } catch (error) {
      tab.close();
      if (!(error instanceof Unauthorized)) {
        session.showNotice(failureText(error, '로그인 창을 열지 못했어요.'));
      }
    }
    setLinkBusy(false);
  }

  async function openLiveView() {
    setLinkBusy(true);
    try {
      setLiveUrl(await session.fetchLink(question));
    } catch (error) {
      setLinkBusy(false);
      if (!(error instanceof Unauthorized)) {
        session.showNotice(failureText(error, '화면을 열지 못했어요.'));
      }
    }
  }

  return (
    <section className={`card open${isLive ? ' wide' : ''}`} data-question-id={question.id}>
      <p className="card-text">{question.text}</p>
      {question.hasLink && liveUrl === null && (
        <button
          type="button"
          className="primary link-button"
          disabled={busy || linkBusy}
          onClick={() => void (isLive ? openLiveView() : openLoginTab())}
        >
          {linkBusy && <span className="spinner" aria-hidden="true" />}
          {isLive ? '화면 열기' : '로그인 창 열기'}
        </button>
      )}
      {question.allowsText && question.kind !== 'ask_user' && (
        <input
          type="text"
          aria-label="직접 입력"
          placeholder="직접 입력"
          maxLength={4000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      )}
      {liveUrl !== null && (
        <div className="frame-wrap">
          <iframe
            title="실시간 화면"
            allow="autoplay; clipboard-read; clipboard-write"
            referrerPolicy="strict-origin"
            src={liveUrl}
          />
        </div>
      )}
      <ul className="options">
        {question.options.map((option) => (
          <li key={option.id}>
            <button
              type="button"
              className={optionClass(option)}
              disabled={busy}
              onClick={() => void choose(option.id)}
            >
              <span className="label">{option.label}</span>
              {option.recommended && <span className="badge">추천</span>}
              {pendingId === option.id && <span className="spinner" aria-hidden="true" />}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
