/**
 * Minimal markdown rendering for streamed agent output: fenced code blocks
 * with a copy button, inline code, bold and links. No external dependency —
 * the HUD stays lean and predictable.
 */
import { useState } from 'preact/hooks';
import { api } from './api';
import { IconCheck, IconCopy } from './icons';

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
        <code key={key++}>{m[1]}</code>,
      );
    } else if (m[2]) {
      parts.push(
        <strong key={key++} class="font-semibold">
          {m[2]}
        </strong>,
      );
    } else if (m[3] && m[4]) {
      parts.push(
        <a key={key++} href={m[4]} target="_blank" rel="noreferrer">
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
    <div class="codeblock">
      <div class="codeblock-head">
        <span class="codeblock-lang">{lang || 'code'}</span>
        <button
          class={`copy-btn ${copied ? 'is-copied' : ''}`}
          aria-label={copied ? '已复制' : '复制代码'}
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
          {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre class="hud-selectable">
        <code>{content}</code>
      </pre>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div class="md">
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
