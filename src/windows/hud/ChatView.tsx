/**
 * Chat view: streaming transcript, attachment capsules, agent switcher,
 * quick actions, stop button. Session context (`--resume`) is tracked so the
 * same CLI conversation continues across turns.
 */
import type { AttachmentInfo, ChatMessage, ProviderStatus } from '../../shared/types';
import { Markdown } from './Markdown';

export interface ChatTurn extends ChatMessage {
  streaming?: boolean;
  toolLine?: string;
}

const ROLE_STYLE: Record<string, string> = {
  user: 'border-[#2c4a3a]/60 bg-[#12201930]',
  assistant: 'border-[#232b36] bg-[#10141a80]',
  system: 'border-[#232b36] bg-transparent text-[#5c6875]',
};

const KIND_TAG: Record<string, string> = {
  text: '',
  image: '🖼',
  binary: '⬛',
  large: '↔',
  dir: '📁',
};

export function AttachmentCapsule({
  a,
  onUnlock,
}: {
  a: AttachmentInfo;
  onUnlock?: (path: string) => void;
}) {
  const sizeLabel = a.is_dir
    ? 'dir'
    : a.size > 1024 * 1024
      ? `${(a.size / 1024 / 1024).toFixed(1)}M`
      : `${Math.max(1, Math.round(a.size / 1024))}K`;
  if (a.sensitive) {
    return (
      <span
        class="group inline-flex max-w-[180px] items-center gap-1 rounded border border-[#5a2a2a] bg-[#2a1518] px-1.5 py-0.5 text-[11px] text-[#ef6a6a]"
        title={`敏感文件已拦截：${a.reason ?? ''}`}
      >
        🔒 <span class="truncate">{a.display}</span>
        {onUnlock && (
          <button
            class="ml-1 rounded px-1 text-[10px] text-[#e5b567] hover:bg-[#3a2025]"
            title="显式解锁后才会传给 CLI"
            onClick={() => onUnlock(a.path)}
          >
            解锁
          </button>
        )}
      </span>
    );
  }
  return (
    <span
      class="inline-flex max-w-[180px] items-center gap-1 rounded border border-[#2c3a4a] bg-[#12202a] px-1.5 py-0.5 text-[11px] text-[#9ecbff]"
      title={a.summary ? `${a.path}\n---\n${a.summary}` : a.path}
    >
      {KIND_TAG[a.kind] || '@'} <span class="truncate">{a.display}</span>
      <span class="text-[#5c6875]">{sizeLabel}</span>
    </span>
  );
}

export function ChatView({
  turns,
  attachments,
  onUnlock,
}: {
  turns: ChatTurn[];
  attachments: AttachmentInfo[];
  onUnlock: (path: string) => void;
}) {
  return (
    <div class="hud-selectable flex-1 overflow-y-auto px-3 py-2">
      {turns.length === 0 && (
        <div class="mt-6 text-center text-[12px] leading-6 text-[#5c6875]">
          <div class="mb-1 text-[15px] text-[#9aa7b4]">pet-agent · read-only</div>
          拖拽文件到桌宠开始分析，或直接输入问题
          <div class="mt-2">/t 待办 · /r 提醒 · /doctor 诊断 · /update 更新 · /help</div>
        </div>
      )}
      {turns.map((t) => (
        <div key={t.id} class={`mb-2 rounded-md border px-2.5 py-2 ${ROLE_STYLE[t.role] ?? ROLE_STYLE.system}`}>
          {t.role === 'user' && t.attachments.length > 0 && (
            <div class="mb-1.5 flex flex-wrap gap-1">
              {t.attachments.map((path) => {
                const info = attachments.find((a) => a.path === path);
                if (info) return <AttachmentCapsule a={info} onUnlock={onUnlock} />;
                return (
                  <span class="rounded border border-[#232b36] px-1.5 py-0.5 text-[11px] text-[#9aa7b4]">
                    @{path.split('/').pop()}
                  </span>
                );
              })}
            </div>
          )}
          {t.role === 'assistant' && t.toolLine && !t.content && (
            <div class="truncate text-[11px] text-[#5c6875]">{t.toolLine}</div>
          )}
          {t.content && <Markdown text={t.content} />}
          {t.streaming && <span class="stream-caret" />}
          {t.role === 'assistant' && t.toolLine && t.content && (
            <div class="mt-1 truncate text-[10px] text-[#5c6875]">… {t.toolLine}</div>
          )}
        </div>
      ))}
    </div>
  );
}

export function StatusBar(props: {
  providerId: string;
  providers: ProviderStatus[];
  onSwitchProvider: (id: string) => void;
  streaming: boolean;
  onStop: () => void;
  cwd: string | null;
  cwdWarning: string | null;
  onNewSession: () => void;
  quickActions: { key: string; label: string }[];
  onQuickAction: (qa: { key: string; label: string; prompt: string }) => void;
  attachmentsCount: number;
  updateBadge: string | null;
  onUpdate: () => void;
}) {
  const provider = props.providers.find((p) => p.id === props.providerId);
  return (
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-[#1a212b] px-3 py-1.5 text-[11px] text-[#9aa7b4]">
      <button
        class={`rounded px-1.5 py-0.5 ${provider?.available ? 'text-[#7ee0a3]' : 'text-[#ef6a6a]'} hover:bg-[#232b36]`}
        title={`Ctrl+Tab 切换 · ${provider?.path ?? '未找到'}`}
        onClick={() => {
          const idx = props.providers.findIndex((p) => p.id === props.providerId);
          const next = props.providers[(idx + 1) % Math.max(1, props.providers.length)];
          if (next) props.onSwitchProvider(next.id);
        }}
      >
        [{props.providerId} ▾]
      </button>
      <span class="rounded bg-[#122019] px-1.5 py-0.5 text-[#7ee0a3]" title="MVP 锁定只读策略">
        Read-Only
      </span>
      {props.cwd && (
        <span class="max-w-[190px] truncate text-[#5c6875]" title={`${props.cwd}${props.cwdWarning ? ` — ${props.cwdWarning}` : ''}`}>
          cwd: {props.cwd.replace(/^\/Users\/[^/]+/, '~')}
        </span>
      )}
      {props.cwdWarning && <span class="text-[#e5b567]" title={props.cwdWarning}>⚠</span>}
      <div class="flex-1" />
      {props.streaming && (
        <button class="rounded border border-[#5a2a2a] px-1.5 py-0.5 text-[#ef6a6a] hover:bg-[#2a1518]" onClick={props.onStop}>
          ⏹ stop
        </button>
      )}
      <button class="rounded px-1.5 py-0.5 text-[#5c6875] hover:bg-[#232b36] hover:text-[#e6edf3]" title="开启新会话" onClick={props.onNewSession}>
        ↺ new
      </button>
      {props.updateBadge && (
        <button class="rounded border border-[#3a3320] bg-[#221e12] px-1.5 py-0.5 text-[#e5b567] hover:bg-[#2e2918]" onClick={props.onUpdate}>
          ↑ {props.updateBadge} 可用 · 点击更新
        </button>
      )}
      {props.attachmentsCount > 0 && props.quickActions.length > 0 && (
        <span class="flex items-center gap-1">
          {props.quickActions.map((qa) => (
            <button
              key={qa.key}
              class="rounded border border-[#232b36] px-1.5 py-0.5 text-[#9ecbff] hover:bg-[#232b36]"
              onClick={() => props.onQuickAction(qa as { key: string; label: string; prompt: string })}
            >
              [{qa.key}] {qa.label}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
