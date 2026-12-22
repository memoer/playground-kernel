import Markdown, { type Components, type Options } from 'react-markdown';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import { KoreanMarkdown } from './KoreanMarkdown.ts';

const REMARK_PLUGINS: Options['remarkPlugins'] = [
  [remarkGfm, { singleTilde: false }],
  remarkCjkFriendly,
  KoreanMarkdown.plugin,
];

const COMPONENTS: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
};

function webLinkOnly(url: string): string {
  return /^https?:\/\//i.test(url) ? url : '';
}

export function AgentAnswer({ text }: { text: string }) {
  return (
    <article className="bubble agent" aria-label="에이전트 답변">
      <Markdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS} urlTransform={webLinkOnly}>
        {text}
      </Markdown>
    </article>
  );
}
