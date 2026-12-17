/**
 * Minimal markdown rendering for streamed agent output: fenced code blocks
 * with a copy button, inline code, bold and links. No external dependency —
 * the HUD stays lean and predictable.
 */
import { useState } from 'preact/hooks';
import { api } from './api';

interface Block {
  kind: 'code' | 'text';
  lang?: string;
  content: string;
}

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.split('\n');
  let buf: string[] = [];
  let inCode = false;
  let lang = '';
  for (const line of lines) {
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      if (!inCode) {
        if (buf.length) blocks.push({ kind: 'text', content: buf.join('\n') });
        buf = [];
        inCode = true;
        lang = fence[1] || '';
      } else {
        blocks.push({ kind: 'code', lang, content: buf.join('\n') });
        buf = [];
        inCode = false;
        lang = '';
      }
      continue;
    }
    buf.push(line);
  }
  if (inCode) {
    blocks.push({ kind: 'code', lang, content: buf.join('\n') });
  } else if (buf.length) {
    blocks.push({ kind: 'text', content: buf.join('\n') });
  }
  return blocks;
}

function renderInline(text: string) {
  // split on `code`, **bold**, [label](url)
  const parts: preact.VNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(<span key={key++}>{text.slice(last, m.index)}</span>);
    if (m[1]) {
      parts.push(
        <code key={key++} class="rounded bg-[#161b23] px-1 py-0.5 text-[12px] text-[#9ecbff]">
          {m[1]}
        </code>,
      );
    } else if (m[2]) {
      parts.push(
        <strong key={key++} class="font-bold">
          {m[2]}
        </strong>,
      );
    } else if (m[3] && m[4]) {
      parts.push(
        <a key={key++} href={m[4]} target="_blank" rel="noreferrer" class="text-[#6fb7ff] underline underline-offset-2">
          {m[3]}
        </a>,
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(<span key={key++}>{text.slice(last)}</span>);
  return parts;
}

function CodeBlock({ lang, content }: { lang?: string; content: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div class="my-2 overflow-hidden rounded-md border border-[#232b36] bg-[#0d1117]">
      <div class="flex items-center justify-between border-b border-[#1a212b] px-2.5 py-1">
        <span class="text-[10px] tracking-wide text-[#5c6875]">{lang || 'code'}</span>
        <button
          class="rounded px-1.5 py-0.5 text-[10px] text-[#9aa7b4] hover:bg-[#232b36] hover:text-[#e6edf3]"
          onClick={() => {
            api.copyText(content).then(
              () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              },
              (err) => console.error('copy failed', err),
            );
          }}
        >
          {copied ? '✓ copied' : 'copy'}
        </button>
      </div>
      <pre class="hud-selectable overflow-x-auto p-2.5 text-[12px] leading-[1.5] text-[#c9d5e1]">
        <code>{content}</code>
      </pre>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div class="text-[13px] leading-[1.65]">
      {blocks.map((b, i) =>
        b.kind === 'code' ? (
          <CodeBlock key={i} lang={b.lang} content={b.content} />
        ) : (
          <div key={i} class="whitespace-pre-wrap break-words">
            {renderInline(b.content)}
          </div>
        ),
      )}
    </div>
  );
}
