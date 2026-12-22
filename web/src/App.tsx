import { useCallback, useEffect, useState } from 'react';
import { ApiClient, type LoginOutcome } from './api/ApiClient.ts';
import { permissionLevelSchema } from './api/schemas.ts';
import { ChatScreen } from './components/ChatScreen.tsx';
import { KeyScreen } from './components/KeyScreen.tsx';

const KEY_STORAGE = 'accessKey';
const CONVERSATION_STORAGE = 'conversationId';

type View =
  | { kind: 'checking' }
  | { kind: 'key'; error: string; attempt: number }
  | { kind: 'app'; api: ApiClient; displayName: string; permissionLevel: string };

function initialView(): View {
  return sessionStorage.getItem(KEY_STORAGE) ? { kind: 'checking' } : { kind: 'key', error: '', attempt: 0 };
}

export function App() {
  const [view, setView] = useState<View>(initialView);

  const showKeyForm = useCallback((error: string) => {
    setView((current) => ({ kind: 'key', error, attempt: current.kind === 'key' ? current.attempt + 1 : 0 }));
  }, []);

  const signOut = useCallback(
    (error: string) => {
      sessionStorage.removeItem(KEY_STORAGE);
      sessionStorage.removeItem(CONVERSATION_STORAGE);
      showKeyForm(error);
    },
    [showKeyForm],
  );

  const enter = useCallback(
    (key: string, outcome: LoginOutcome, quiet: boolean) => {
      if (outcome.kind === 'ok') {
        sessionStorage.setItem(KEY_STORAGE, key);
        setView({
          kind: 'app',
          api: outcome.api,
          displayName: outcome.me.displayName,
          permissionLevel: outcome.me.permissionLevel,
        });
      } else if (outcome.kind === 'rejected') {
        sessionStorage.removeItem(KEY_STORAGE);
        showKeyForm(quiet ? '' : '접근 키가 올바르지 않아요');
      } else {
        showKeyForm('서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.');
      }
    },
    [showKeyForm],
  );

  useEffect(() => {
    const saved = sessionStorage.getItem(KEY_STORAGE);
    if (!saved) {
      return;
    }
    let ignore = false;
    ApiClient.login(saved, signOut)
      .then((outcome) => {
        if (!ignore) {
          enter(saved, outcome, true);
        }
      })
      .catch(console.error);
    return () => {
      ignore = true;
    };
  }, [enter, signOut]);

  async function submitKey(key: string) {
    enter(key, await ApiClient.login(key, signOut), false);
  }

  if (view.kind === 'checking') {
    return (
      <main className="key-view">
        <p className="loading" role="status">
          <span className="spinner" aria-hidden="true" />
          접근 키를 확인하는 중이에요…
        </p>
      </main>
    );
  }
  if (view.kind === 'key') {
    return <KeyScreen key={view.attempt} error={view.error} onSubmit={submitKey} />;
  }
  const level = permissionLevelSchema.safeParse(view.permissionLevel);
  return <ChatScreen api={view.api} displayName={view.displayName} initialLevel={level.success ? level.data : null} />;
}
