/**
 * Chat view: streaming transcript, attachment capsules, agent switcher,
 * session history switcher, quick actions, stop button. Session context
 * (`--resume`) is tracked so the same CLI conversation continues across turns.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AttachmentInfo, ChatMessage, ModelOption, ProviderStatus, SessionInfo } from '../../shared/types';
import { Markdown } from './Markdown';
import { api } from './api';
import {
  IconActivity,
  IconAlert,
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconClock,
  IconCopy,
  IconLock,
  IconRefresh,
  IconRotate,
  IconStop,
  IconX,
  KIND_ICON,
} from './icons';

export interface ChatTurn extends ChatMessage {
  streaming?: boolean;
  toolLine?: string;
}

/** Stay glued to the bottom only while the user is already near it (< 48px). */
function useStickyScroll(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  return {
    ref,
    onScroll: () => {
      const el = ref.current;
      if (!el) return;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    },
  };
}

export function AttachmentCapsule({
  a,
  onUnlock,
  onRemove,
}: {
  a: AttachmentInfo;
  onUnlock?: (path: string) => void;
  onRemove?: () => void;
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
        {onRemove && (
          <button class="capsule-x" title="移除该附件" aria-label={`移除附件 ${a.display}`} onClick={onRemove}>
            <IconX size={9} />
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
      {onRemove && (
        <button class="capsule-x" title="移除该附件" aria-label={`移除附件 ${a.display}`} onClick={onRemove}>
          <IconX size={9} />
        </button>
      )}
    </span>
  );
}

/** Per-turn "copy full answer" action for finished assistant replies. */
function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      class={`turn-copy ${copied ? 'is-copied' : ''}`}
      title={copied ? '已复制' : '复制全文'}
      aria-label={copied ? '已复制全文' : '复制全文'}
      onClick={() => {
        api.copyText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          },
          (err) => console.error('copy failed', err),
        );
      }}
    >
      {copied ? <IconCheck size={11} /> : <IconCopy size={11} />}
      {copied ? '已复制' : '复制全文'}
    </button>
  );
}

function relativeTime(ts: number): string {
  const delta = Date.now() - ts;
  const m = Math.floor(delta / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

export function ChatView({
  turns,
  attachments,
  onUnlock,
  onCmd,
}: {
  turns: ChatTurn[];
  attachments: AttachmentInfo[];
  onUnlock: (path: string) => void;
  /** empty-state command chip → run the slash command directly */
  onCmd?: (cmd: string) => void;
}) {
  const scroll = useStickyScroll(turns);
  return (
    <div class="chat-scroll hud-selectable" ref={scroll.ref} onScroll={scroll.onScroll}>
      {turns.length === 0 && (
        <div class="empty">
          <div class="empty-title">问点什么，或把文件拖给桌宠</div>
          <div class="empty-sub">拖拽文件到桌宠即可投喂上下文，Ctrl+Tab 切换 Agent</div>
          <div class="empty-cmds">
            {(
              [
                ['/t', '待办'],
                ['/r', '提醒'],
                ['/doctor', '诊断'],
                ['/help', '全部指令'],
              ] as const
            ).map(([cmd, label]) => (
              <button
                key={cmd}
                class="cmd-chip is-btn"
                title={`执行 ${cmd}`}
                onClick={() => onCmd?.(cmd)}
              >
                <code>{cmd}</code>
                {label}
              </button>
            ))}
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
          {t.role === 'assistant' && !t.streaming && t.content && (
            <CopyAnswer text={t.content} />
          )}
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

/** Outside-click close hook shared by the statusbar popovers. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return { open, setOpen, rootRef };
}

/** Agent picker popover, visually aligned with ModelSwitch: one row per CLI
 * with an availability dot and the resolved path as the row tooltip. */
function AgentSwitch({
  providerId,
  providers,
  onSwitchProvider,
}: {
  providerId: string;
  providers: ProviderStatus[];
  onSwitchProvider: (id: string) => void;
}) {
  const { open, setOpen, rootRef } = usePopover();
  const provider = providers.find((p) => p.id === providerId);
  return (
    <span class="model-switch" ref={rootRef}>
      <button
        class={`agent-chip ${provider?.available ? 'is-ok' : 'is-missing'}`}
        title={`Ctrl+Tab 切换，当前指向 ${provider?.path ?? '未找到'}`}
        aria-label={`切换 Agent，当前 ${providerId}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="agent-id">{providerId}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <span class="model-pop" role="menu" aria-label="Agent 选择">
          {providers.map((p) => {
            const active = p.id === providerId;
            return (
              <button
                key={p.id}
                class={`model-item ${active ? 'is-active' : ''}`}
                role="menuitemradio"
                aria-checked={active}
                title={p.available ? p.path ?? `${p.bin} 已检测到` : `未在 PATH 中找到 ${p.bin}，可在设置中修改`}
                onClick={() => {
                  setOpen(false);
                  onSwitchProvider(p.id);
                }}
              >
                <span class="model-item-check">
                  <span class={`agent-dot ${p.available ? 'is-ok' : 'is-missing'}`} />
                </span>
                <span class="model-item-label">{p.id}</span>
                <span class="model-item-id">{p.available ? (p.enabled ? '' : '已禁用') : '未安装'}</span>
              </button>
            );
          })}
          {providers.length === 0 && <span class="model-empty">未检测到可用 Agent CLI</span>}
        </span>
      )}
    </span>
  );
}

/** Compact model quick-switcher for the status bar: dynamically detected
 * options (user overrides first), CLI default, a one-line custom input and a
 * restrained refresh action — persisted through `set_provider_model`. */
function ModelSwitch({
  providerId,
  model,
  modelOptions,
  onSetModel,
  onRefreshModels,
  refreshingModels,
}: {
  providerId: string;
  model: string;
  modelOptions: ModelOption[];
  onSetModel: (model: string) => void;
  onRefreshModels: () => void;
  refreshingModels: boolean;
}) {
  const { open, setOpen, rootRef } = usePopover();
  const [custom, setCustom] = useState('');

  const choose = (m: string) => {
    setOpen(false);
    setCustom('');
    onSetModel(m);
  };

  const options: Array<{ value: string; label: string; id: string | null }> = [
    { value: '', label: '默认（跟随 CLI）', id: null },
    ...modelOptions.map((m) => ({
      value: m.id,
      label: m.label,
      id: m.label === m.id ? null : m.id,
    })),
  ];

  return (
    <span class="model-switch" ref={rootRef}>
      <button
        class={`model-chip ${model ? 'is-set' : ''}`}
        title={`当前模型：${model || '默认（跟随 CLI 配置）'}，点击切换`}
        aria-label={`切换 ${providerId} 模型，当前 ${model || '默认'}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="model-name">{model || '默认模型'}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <span class="model-pop" role="menu" aria-label="模型选择">
          <button
            class={`model-refresh ${refreshingModels ? 'is-loading' : ''}`}
            title="重新探测本机可用模型"
            disabled={refreshingModels}
            onClick={() => onRefreshModels()}
          >
            <IconRefresh size={11} />
            {refreshingModels ? '探测中…' : '刷新模型'}
          </button>
          {options.map((o) => {
            const active = o.value === model;
            return (
              <button
                key={o.value || '__default__'}
                class={`model-item ${active ? 'is-active' : ''}`}
                role="menuitemradio"
                aria-checked={active}
                title={o.value ? `切换到 ${o.value}` : '恢复 CLI 自身配置的默认模型'}
                onClick={() => choose(o.value)}
              >
                <span class="model-item-check">{active && <IconCheck size={11} />}</span>
                <span class="model-item-label">{o.label}</span>
                {o.id && <span class="model-item-id">{o.id}</span>}
              </button>
            );
          })}
          {modelOptions.length === 0 && !refreshingModels && (
            <span class="model-empty">未探测到模型列表，可点击上方按钮刷新</span>
          )}
          <span class="model-custom">
            <input
              class="model-custom-input"
              value={custom}
              placeholder="自定义模型 ID，回车应用"
              aria-label="自定义模型名称"
              onInput={(e) => setCustom((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') {
                  const v = custom.trim();
                  if (v) choose(v);
                } else if (e.key === 'Escape') {
                  setOpen(false);
                }
              }}
            />
          </span>
        </span>
      )}
    </span>
  );
}

/** Session history switcher: recent SQLite sessions + "start a new one". */
function SessionSwitch({
  sessions,
  activeSessionId,
  onPickSession,
  onNewSession,
}: {
  sessions: SessionInfo[];
  activeSessionId: string | null;
  onPickSession: (id: string) => void;
  onNewSession: () => void;
}) {
  const { open, setOpen, rootRef } = usePopover();
  return (
    <span class="model-switch" ref={rootRef}>
      <button
        class="model-chip"
        title="切换历史会话，或开启新会话"
        aria-label="历史会话"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <IconClock size={11} />
        <span class="model-name">会话</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <span class="model-pop session-pop" role="menu" aria-label="历史会话">
          <button
            class={`model-item ${activeSessionId === null ? 'is-active' : ''}`}
            role="menuitemradio"
            aria-checked={activeSessionId === null}
            title="下一次提问不再复用上下文"
            onClick={() => {
              setOpen(false);
              onNewSession();
            }}
          >
            <span class="model-item-check">{activeSessionId === null && <IconCheck size={11} />}</span>
            <span class="model-item-label">开启新会话</span>
          </button>
          <span class="session-sep" />
          {sessions.map((s) => {
            const active = s.id === activeSessionId;
            return (
              <button
                key={s.id}
                class={`model-item session-item ${active ? 'is-active' : ''}`}
                role="menuitemradio"
                aria-checked={active}
                title={`${s.title || s.cwd} · ${s.provider} · ${relativeTime(s.updated_at)}`}
                onClick={() => {
                  setOpen(false);
                  onPickSession(s.id);
                }}
              >
                <span class="model-item-check">{active && <IconCheck size={11} />}</span>
                <span class="session-item-body">
                  <span class="session-item-title">{s.title || s.cwd}</span>
                  <span class="session-item-meta">
                    {s.provider} · {relativeTime(s.updated_at)} · {s.messages.length} 条
                  </span>
                </span>
              </button>
            );
          })}
          {sessions.length === 0 && (
            <span class="model-empty">暂无历史会话，发送第一条消息后会出现在这里</span>
          )}
        </span>
      )}
    </span>
  );
}

export function StatusBar(props: {
  providerId: string;
  providers: ProviderStatus[];
  onSwitchProvider: (id: string) => void;
  model: string;
  modelOptions: ModelOption[];
  onSetModel: (model: string) => void;
  onRefreshModels: () => void;
  refreshingModels: boolean;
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
  sessions: SessionInfo[];
  activeSessionId: string | null;
  onPickSession: (id: string) => void;
}) {
  return (
    <div class="statusbar">
      <AgentSwitch
        providerId={props.providerId}
        providers={props.providers}
        onSwitchProvider={props.onSwitchProvider}
      />
      <ModelSwitch
        providerId={props.providerId}
        model={props.model}
        modelOptions={props.modelOptions}
        onSetModel={props.onSetModel}
        onRefreshModels={props.onRefreshModels}
        refreshingModels={props.refreshingModels}
      />
      <SessionSwitch
        sessions={props.sessions}
        activeSessionId={props.activeSessionId}
        onPickSession={props.onPickSession}
        onNewSession={props.onNewSession}
      />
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
