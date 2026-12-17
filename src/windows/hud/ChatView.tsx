/**
 * Chat view: streaming transcript, attachment capsules, agent switcher,
 * quick actions, stop button. Session context (`--resume`) is tracked so the
 * same CLI conversation continues across turns.
 */
import type { AttachmentInfo, ChatMessage, ProviderStatus } from '../../shared/types';
import { Markdown } from './Markdown';
import {
  IconActivity,
  IconAlert,
  IconArrowUp,
  IconChevronDown,
  IconLock,
  IconRotate,
  IconStop,
  KIND_ICON,
} from './icons';

export interface ChatTurn extends ChatMessage {
  streaming?: boolean;
  toolLine?: string;
}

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
        class="capsule capsule-sensitive"
        title={`敏感文件已拦截：${a.reason ?? ''}`}
      >
        <IconLock size={12} />
        <span class="capsule-name">{a.display}</span>
        {onUnlock && (
          <button
            class="capsule-unlock"
            title="显式解锁后才会传给 CLI"
            onClick={() => onUnlock(a.path)}
          >
            解锁
          </button>
        )}
      </span>
    );
  }
  const KindIcon = KIND_ICON[a.kind] ?? KIND_ICON.text;
  return (
    <span
      class="capsule"
      title={a.summary ? `${a.path}\n---\n${a.summary}` : a.path}
    >
      <KindIcon size={12} />
      <span class="capsule-name">{a.display}</span>
      <span class="capsule-size">{sizeLabel}</span>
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
    <div class="chat-scroll hud-selectable">
      {turns.length === 0 && (
        <div class="empty">
          <div class="empty-title">问点什么，或把文件拖给桌宠</div>
          <div class="empty-sub">拖拽文件到桌宠即可投喂上下文，Ctrl+Tab 切换 Agent</div>
          <div class="empty-cmds">
            <span class="cmd-chip"><code>/t</code>待办</span>
            <span class="cmd-chip"><code>/r</code>提醒</span>
            <span class="cmd-chip"><code>/doctor</code>诊断</span>
            <span class="cmd-chip"><code>/help</code>全部指令</span>
          </div>
        </div>
      )}
      {turns.map((t) => (
        <div
          key={t.id}
          class={
            t.role === 'user' ? 'turn-user' : t.role === 'assistant' ? 'turn-asst' : 'turn-sys'
          }
        >
          {t.role === 'user' && t.attachments.length > 0 && (
            <div class="capsule-row">
              {t.attachments.map((path) => {
                const info = attachments.find((a) => a.path === path);
                if (info) return <AttachmentCapsule key={path} a={info} onUnlock={onUnlock} />;
                return (
                  <span key={path} class="capsule">
                    <span class="capsule-name">@{path.split('/').pop()}</span>
                  </span>
                );
              })}
            </div>
          )}
          {t.role === 'assistant' && t.toolLine && !t.content && (
            <div class="tool-line">
              <IconActivity size={11} />
              <span>{t.toolLine}</span>
            </div>
          )}
          {t.content && <Markdown text={t.content} />}
          {t.streaming && <span class="stream-caret" />}
          {t.role === 'assistant' && t.toolLine && t.content && (
            <div class="tool-line tool-line-sub">
              <IconActivity size={11} />
              <span>{t.toolLine}</span>
            </div>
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
    <div class="statusbar">
      <button
        class={`agent-chip ${provider?.available ? 'is-ok' : 'is-missing'}`}
        title={`Ctrl+Tab 切换，当前指向 ${provider?.path ?? '未找到'}`}
        aria-label={`切换 Agent，当前 ${props.providerId}`}
        onClick={() => {
          const idx = props.providers.findIndex((p) => p.id === props.providerId);
          const next = props.providers[(idx + 1) % Math.max(1, props.providers.length)];
          if (next) props.onSwitchProvider(next.id);
        }}
      >
        <span class="agent-id">{props.providerId}</span>
        <IconChevronDown size={12} />
      </button>
      <span class="pill" title="MVP 锁定只读策略，不会写入任何文件">
        <IconLock size={11} />
        只读
      </span>
      {props.cwd && (
        <span
          class="cwd"
          title={`${props.cwd}${props.cwdWarning ? `，${props.cwdWarning}` : ''}`}
        >
          {props.cwd.replace(/^\/Users\/[^/]+/, '~')}
        </span>
      )}
      {props.cwdWarning && (
        <span class="cwd-warn" title={props.cwdWarning}>
          <IconAlert size={13} />
        </span>
      )}
      <div class="flex-1" />
      {props.streaming && (
        <button class="chip-btn chip-stop" onClick={props.onStop}>
          <IconStop size={12} />
          停止
        </button>
      )}
      <button
        class="chip-btn"
        title="开启新会话，下次提问不再复用上下文"
        onClick={props.onNewSession}
      >
        <IconRotate size={12} />
        新会话
      </button>
      {props.updateBadge && (
        <button class="chip-btn chip-update" onClick={props.onUpdate}>
          <IconArrowUp size={12} />
          v{props.updateBadge} 可用
        </button>
      )}
      {props.attachmentsCount > 0 && props.quickActions.length > 0 && (
        <span class="inline-flex items-center gap-1">
          {props.quickActions.map((qa) => (
            <button
              key={qa.key}
              class="qa-btn"
              onClick={() => props.onQuickAction(qa as { key: string; label: string; prompt: string })}
            >
              <kbd>{qa.key}</kbd>
              {qa.label}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
