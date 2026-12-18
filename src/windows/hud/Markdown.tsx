/**
 * Minimal markdown rendering for streamed agent output: fenced code blocks
 * with a copy button, inline code, bold, links, `#`–`###` headings,
 * unordered/ordered lists and `>` quotes. No external dependency — the HUD
 * stays lean and predictable.
 */
import { useState } from 'preact/hooks';
import { api } from './api';
import { IconCheck, IconCopy } from './icons';

interface Block {
  kind: 'code' | 'text';
  lang?: string;
  content: string;
}

interface Piece {
  kind: 'p' | 'h1' | 'h2' | 'h3' | 'quote' | 'ul' | 'ol';
  /** paragraph/heading/quote source; per-item source for lists. */
  text: string;
  items?: string[];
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

/** Split a plain-text block into paragraphs / headings / lists / quotes. */
export function parsePieces(src: string): Piece[] {
  const pieces: Piece[] = [];
  const lines = src.split('\n');
  let para: string[] = [];
  let list: { kind: 'ul' | 'ol' | 'quote'; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length) {
      pieces.push({ kind: 'p', text: para.join('\n') });
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      pieces.push({ kind: list.kind, text: '', items: list.items });
      list = null;
    }
  };

  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const quoted = line.match(/^\s*>\s?(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      pieces.push({ kind: `h${heading[1].length}` as Piece['kind'], text: heading[2] });
    } else if (bullet) {
      flushPara();
      if (list?.kind !== 'ul') {
        flushList();
        list = { kind: 'ul', items: [] };
      }
      list.items.push(bullet[1]);
    } else if (ordered) {
      flushPara();
      if (list?.kind !== 'ol') {
        flushList();
        list = { kind: 'ol', items: [] };
      }
      list.items.push(ordered[1]);
    } else if (quoted) {
      flushPara();
      if (list?.kind !== 'quote') {
        flushList();
        list = { kind: 'quote', items: [] };
      }
      list.items.push(quoted[1]);
    } else if (line.trim() === '') {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return pieces;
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

function TextBlock({ content }: { content: string }) {
  const pieces = parsePieces(content);
  return (
    <>
      {pieces.map((p, i) => {
        switch (p.kind) {
          case 'h1':
            return (
              <div key={i} class="md-h1">
                {renderInline(p.text)}
              </div>
            );
          case 'h2':
            return (
              <div key={i} class="md-h2">
                {renderInline(p.text)}
              </div>
            );
          case 'h3':
            return (
              <div key={i} class="md-h3">
                {renderInline(p.text)}
              </div>
            );
          case 'quote':
            return (
              <blockquote key={i} class="md-quote hud-selectable">
                {renderInline(p.items!.join('\n'))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={i} class="md-list">
                {p.items!.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={i} class="md-list md-list-ol">
                {p.items!.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ol>
            );
          default:
            return (
              <div key={i} class="whitespace-pre-wrap break-words">
                {renderInline(p.text)}
              </div>
            );
        }
      })}
    </>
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
          <TextBlock key={i} content={b.content} />
        ),
      )}
    </div>
  );
}
