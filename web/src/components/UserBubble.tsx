export function UserBubble({ text }: { text: string }) {
  return (
    <article className="bubble user" aria-label="내가 보낸 말">
      {text}
    </article>
  );
}
