import 'katex/dist/katex.min.css';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { asMarkdown } from '../../contracts/workspace';

function formatFencedJson(source: string): string {
  return source.replace(/```(text|json)?\r?\n([\s\S]*?)\r?\n```/g, (full, _lang, body: string) => {
    const trimmed = body.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return full;
    try {
      return '```json\n' + JSON.stringify(JSON.parse(trimmed), null, 2) + '\n```';
    } catch {
      return full;
    }
  });
}

export default function RichMarkdown({ text, readOnly }: { text: string; readOnly?: boolean }) {
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}
    disallowedElements={readOnly ? ['img'] : undefined}
    components={{
      table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
      a: ({ href, children }) => readOnly
        ? href && /^https?:\/\//i.test(href)
          ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          : <span>{children}</span>
        : <a href={href}>{children}</a>,
    }}>{formatFencedJson(asMarkdown(text))}</ReactMarkdown>;
}
