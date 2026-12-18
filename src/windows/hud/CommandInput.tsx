/**
 * Command input: slash-command parsing + keyboard contract
 * (Enter send · ↑/↓ history · Ctrl+Tab switch agent handled at App level).
 */
import { useEffect, useRef } from 'preact/hooks';
import { IconInfo, IconPrompt } from './icons';

export interface SlashHandlers {
  onSend: (text: string) => void;
  onTodo: (content: string | null) => void;
  onReminder: (expr: string, message: string) => void;
  onDoctor: () => void;
  onSettings: () => void;
  onUpdate: () => void;
  onHelp: () => void;
  onPet: (petId: string | null) => void;
  onMcp: () => void;
  onModel: (name: string | null) => void;
  onNewSession: () => void;
  onClearFeed: () => void;
}

export function parseSlash(raw: string, h: SlashHandlers): boolean {
  const text = raw.trim();
  if (!text.startsWith('/')) {
    if (text) h.onSend(text);
    return true;
  }
  const [cmd, ...rest] = text.split(/\s+/);
  const body = rest.join(' ').trim();
  switch (cmd) {
    case '/t':
    case '/todo':
      h.onTodo(body || null);
      return true;
    case '/r':
    case '/remind': {
      if (!body) {
        h.onTodo(null); // opens the tasks view
        return true;
      }
      const m = body.match(/^(\S+)\s+([\s\S]+)$/);
      if (!m) {
        h.onHelp();
        return true;
      }
      h.onReminder(m[1], m[2]);
      return true;
    }
    case '/doctor':
      h.onDoctor();
      return true;
    case '/settings':
    case '/config':
      h.onSettings();
      return true;
    case '/update':
      h.onUpdate();
      return true;
    case '/help':
    case '/?':
      h.onHelp();
      return true;
    case '/pet':
    case '/pets':
      h.onPet(body || null);
      return true;
    case '/mcp':
      h.onMcp();
      return true;
    case '/model':
      h.onModel(body || null);
      return true;
    case '/new':
      h.onNewSession();
      return true;
    case '/clear':
      h.onClearFeed();
      return true;
    default:
      return false;
  }
}

export function CommandInput({
  value,
  onInput,
  onSubmit,
  history,
  hint,
  disabled,
}: {
  value: string;
  onInput: (v: string) => void;
  onSubmit: (raw: string) => void;
  history: string[];
  hint: string | null;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const histIdx = useRef<number>(-1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div class="dock">
      <div class="input-dock">
        <span class="prompt-glyph" aria-hidden="true">
          <IconPrompt size={14} />
        </span>
        <input
          ref={inputRef}
          class="dock-input"
          placeholder={disabled ? 'agent 运行中…' : '问题或指令，/help 查看全部'}
          aria-label="问题或指令"
          value={value}
          disabled={disabled}
          onInput={(e) => onInput((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const raw = value;
              onInput('');
              histIdx.current = -1;
              onSubmit(raw);
            } else if (e.key === 'ArrowUp' && !value) {
              if (history.length) {
                histIdx.current = histIdx.current < 0 ? history.length - 1 : Math.max(0, histIdx.current - 1);
                onInput(history[histIdx.current]);
              }
              e.preventDefault();
            } else if (e.key === 'ArrowDown' && !value) {
              if (histIdx.current >= 0 && histIdx.current < history.length - 1) {
                histIdx.current += 1;
                onInput(history[histIdx.current]);
              } else {
                histIdx.current = -1;
                onInput('');
              }
              e.preventDefault();
            } else if (e.key === 'Escape') {
              // App-level handler decides (banner / abort / hide)
              e.stopPropagation();
            }
          }}
        />
      </div>
      {hint && (
        <div class="hint-row">
          <IconInfo size={11} />
          <span>{hint}</span>
        </div>
      )}
    </div>
  );
}
