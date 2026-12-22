import { useEffect, useState } from 'react';
import type { ChatSession } from '../chat/ChatSession.ts';

type Props = { session: ChatSession; imageId: string; caption: string };
type ImageState = { kind: 'loading' } | { kind: 'ready'; url: string } | { kind: 'gone' };

export function ChatImage({ session, imageId, caption }: Props) {
  const [state, setState] = useState<ImageState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    session
      .loadImage(imageId, controller.signal)
      .then((blob) => {
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setState({ kind: 'ready', url: objectUrl });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ kind: 'gone' });
        }
      });
    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [session, imageId]);

  return (
    <figure className={`chat-image${state.kind === 'loading' ? ' is-loading' : ''}`}>
      {state.kind === 'gone' ? (
        <p className="image-gone">이미지를 더 이상 볼 수 없어요</p>
      ) : (
        <img alt={caption} src={state.kind === 'ready' ? state.url : undefined} />
      )}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
