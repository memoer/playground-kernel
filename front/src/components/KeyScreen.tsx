import { useEffect, useRef, useState, type SubmitEvent } from 'react';

type Props = { error: string; onSubmit: (key: string) => Promise<void> };

export function KeyScreen({ error, onSubmit }: Props) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = value.trim();
    if (!key) {
      return;
    }
    setPending(true);
    try {
      await onSubmit(key);
    } finally {
      setPending(false);
    }
  }

  return (
    <main id="key-view" className="key-view">
      <form id="key-form" className="key-form" onSubmit={(event) => void submit(event)}>
        <h1>브라우저 에이전트</h1>
        <label htmlFor="key-input">접근 키</label>
        <input
          id="key-input"
          type="password"
          autoComplete="off"
          required
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" className="primary" disabled={pending}>
          시작하기
        </button>
        {error && (
          <p id="key-error" className="error-text" role="alert">
            {error}
          </p>
        )}
      </form>
    </main>
  );
}
