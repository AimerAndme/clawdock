/**
 * Command input: slash-command parsing + keyboard contract
 * (Enter send · Shift+Enter newline · ↑/↓ history · Ctrl+Tab switch agent
 * handled at App level · Esc bubbles up to the App-level window listener).
 */
import { useEffect, useRef } from 'preact/hooks';
import { IconInfo, IconPrompt } from './icons';

/** Auto-grow cap: ~5 lines before the textarea starts scrolling. */
const DOCK_INPUT_MAX_H = 108;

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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // History browse cursor: -1 = not browsing; 0 = newest … history.length-1 = oldest.
  const histIdx = useRef(-1);
  // Draft the user typed before entering history browse; restored on ↓ at the bottom.
  const draft = useRef('');

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // auto-height: grow with content, scroll past ~5 lines
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, DOCK_INPUT_MAX_H)}px`;
  }, [value]);

  return (
    <div class="dock">
      <div class="input-dock">
        <span class="prompt-glyph" aria-hidden="true">
          <IconPrompt size={14} />
        </span>
        <textarea
          ref={inputRef}
          class="dock-input"
          rows={1}
          placeholder={disabled ? 'agent 运行中…' : '问题或指令，/help 查看全部'}
          aria-label="问题或指令"
          value={value}
          disabled={disabled}
          onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            // IME composition: the Enter that confirms a candidate must not send.
            const composing = e.isComposing || e.keyCode === 229;
            if (e.key === 'Enter') {
              if (composing) return;
              if (e.shiftKey) return; // soft newline
              e.preventDefault();
              const raw = value;
              onInput('');
              histIdx.current = -1;
              draft.current = '';
              onSubmit(raw);
            } else if (e.key === 'ArrowUp') {
              // browse history: continue paging even when the input is non-empty
              if (histIdx.current >= 0) {
                e.preventDefault();
                if (histIdx.current < history.length - 1) {
                  histIdx.current += 1;
                  onInput(history[histIdx.current]);
                }
              } else if (!value && history.length) {
                e.preventDefault();
                draft.current = value;
                histIdx.current = 0;
                onInput(history[0]);
              }
            } else if (e.key === 'ArrowDown') {
              if (histIdx.current >= 0) {
                e.preventDefault();
                if (histIdx.current > 0) {
                  histIdx.current -= 1;
                  onInput(history[histIdx.current]);
                } else {
                  // past the newest entry: restore the pre-browse draft
                  histIdx.current = -1;
                  onInput(draft.current);
                }
              }
            } else if (e.key === 'Escape') {
              // no stopPropagation: the App-level window listener decides
              // (banner → back to chat → abort stream → hide HUD)
            } else if (
              histIdx.current >= 0 &&
              e.key.length === 1 &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.altKey
            ) {
              // the user edits a recalled entry: leave history browse mode
              histIdx.current = -1;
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
