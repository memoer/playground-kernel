import { useState, type KeyboardEvent, type Ref, type SubmitEvent } from 'react';
import { ChatSession, type ChatSnapshot } from '../chat/ChatSession.ts';

type Props = { snapshot: ChatSnapshot; session: ChatSession; inputRef: Ref<HTMLTextAreaElement> };

export function Composer({ snapshot, session, inputRef }: Props) {
  const [text, setText] = useState('');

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
      <p id="composer-hint" className="hint composer-hint" role="status" hidden={!snapshot.hint}>
        {snapshot.hint}
      </p>
      <label htmlFor="message" className="visually-hidden">
        메시지
      </label>
      <textarea
        id="message"
        ref={inputRef}
        rows={1}
        maxLength={4000}
        placeholder={ChatSession.MODES[snapshot.mode].placeholder}
        aria-describedby="composer-hint"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <button id="send" type="submit" className="primary" disabled={snapshot.sending}>
        보내기
      </button>
    </form>
  );
}
