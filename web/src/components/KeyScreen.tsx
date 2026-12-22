import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { BrandMark } from './BrandMark.tsx';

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
        <BrandMark />
        <h1>브라우저 에이전트</h1>
        <label htmlFor="key-input">접근 키</label>
        <input
          id="key-input"
          type="password"
          autoComplete="off"
          required
          aria-invalid={error !== ''}
          aria-describedby={error ? 'key-error' : undefined}
          ref={inputRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        {error && (
          <p id="key-error" className="error-text" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="primary" disabled={pending}>
          {pending && <span className="spinner" aria-hidden="true" />}
          시작하기
        </button>
      </form>
    </main>
  );
}
