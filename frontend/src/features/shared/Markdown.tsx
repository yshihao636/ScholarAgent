import { lazy, Suspense } from 'react';
import { asMarkdown } from '../../contracts/workspace';

const RichMarkdown = lazy(() => import('./RichMarkdown'));

export function Markdown({ text, readOnly }: { text: string; readOnly?: boolean }) {
  // No HTML, link or image parsing during SSR or while the rich renderer loads.
  const formatted = asMarkdown(text);
  const fallback = formatted !== text
    ? <pre><code className="language-json">{formatted.slice(8, -4)}</code></pre>
    : <div className="whitespace-pre-wrap">{text}</div>;
  if (typeof window === 'undefined') return fallback;
  return <Suspense fallback={fallback}><RichMarkdown text={text} readOnly={readOnly} /></Suspense>;
}
