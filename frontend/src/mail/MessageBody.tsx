import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import copy from '../data/mail.json';
import { messageDocument } from './messageHtml';

const MAX_HEIGHT = 40_000;

/** An HTML mail in an iframe as tall as its content. `allow-same-origin` is
 *  only there so this page can measure it; with no `allow-scripts`, nothing
 *  inside can run, so the mail can't use it. */
export function HtmlBody({ html, showImages }: { html: string; showImages: boolean }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const srcDoc = useMemo(() => messageDocument(html, showImages), [html, showImages]);

  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);

  function handleLoad() {
    const body = frameRef.current?.contentDocument?.body;
    if (!body) return;
    const measure = () => {
      // A wide table brings a scrollbar at the bottom; leave room for it.
      const scrollbar = body.offsetHeight - body.clientHeight;
      const next = Math.min(MAX_HEIGHT, Math.ceil(body.getBoundingClientRect().height) + Math.max(0, scrollbar));
      setHeight((h) => (Math.abs(h - next) > 1 ? next : h));
    };
    measure();
    observer.current?.disconnect();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(body);
  }

  return (
    <iframe
      ref={frameRef}
      title={copy.reader.bodyTitle}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      onLoad={handleLoad}
      style={{ height }}
      className="block w-full border-0"
    />
  );
}

const LINK = /https?:\/\/[^\s<>"']+|[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

/** Plain text as written, with web and email addresses turned into links. */
export function TextBody({ text, onMailTo }: { text: string; onMailTo: (email: string) => void }) {
  if (!text.trim()) return <p className="text-body-sm text-text-500 italic">{copy.reader.emptyBody}</p>;
  return (
    <div className="text-body whitespace-pre-wrap text-text-900 [overflow-wrap:anywhere]">{linkify(text, onMailTo)}</div>
  );
}

function linkify(text: string, onMailTo: (email: string) => void): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    // "(https://simart.az)." is a link without the bracket and the full stop.
    let value = match[0].replace(/[.,;:!?»”]+$/, '');
    while (value.endsWith(')') && value.split('(').length < value.split(')').length) value = value.slice(0, -1).replace(/[.,;:!?]+$/, '');
    const isUrl = /^https?:/i.test(value);
    if (isUrl && !URL.canParse(value)) continue;
    parts.push(text.slice(last, match.index));
    parts.push(
      isUrl ? (
        <a key={match.index} href={value} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">
          {value}
        </a>
      ) : (
        <button
          key={match.index}
          type="button"
          onClick={() => onMailTo(value)}
          className="inline text-left text-primary underline underline-offset-2 select-text [overflow-wrap:anywhere]"
        >
          {value}
        </button>
      ),
    );
    last = match.index + value.length;
  }
  parts.push(text.slice(last));
  return parts;
}
