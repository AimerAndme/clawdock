/**
 * HUD App: chat / tasks / doctor views, drag-feed context, slash commands,
 * reminder banner, update badge, MCP toasts. Esc / Ctrl+Tab contract lives
 * here so it works no matter which element holds focus.
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { listen } from '@tauri-apps/api/event';
import type {
  AppConfigView,
  AttachmentInfo,
  DoctorReport,
  FeedContext,
  McpStatus,
  PetInfo,
  ProviderStatus,
  QuickAction,
  Reminder,
  SettingsUpdate,
  Todo,
  UpdateStatus,
} from '../../shared/types';
import { api, events, type PromptResult } from './api';
import { ChatView, StatusBar, type ChatTurn } from './ChatView';
import { TaskView } from './TaskView';
import { DoctorView } from './DoctorView';
import { SettingsView } from './SettingsView';
import { CommandInput, parseSlash } from './CommandInput';

type View = 'chat' | 'tasks' | 'doctor' | 'settings';

const HOME_FALLBACK = '~';

let turnSeq = 1;

export function App() {
  const [view, setView] = useState<View>('chat');
  const [config, setConfig] = useState<AppConfigView | null>(null);
  const [pets, setPets] = useState<PetInfo[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [providerId, setProviderId] = useState('cc');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [feed, setFeed] = useState<FeedContext | null>(null);
  const [unlocked, setUnlocked] = useState<Set<string>>(new Set());
  const [todos, setTodos] = useState<Todo[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [selectedTodo, setSelectedTodo] = useState<number | null>(null);
  const [selectedReminder, setSelectedReminder] = useState<number | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [banner, setBanner] = useState<{ id: number; message: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [updateBadge, setUpdateBadge] = useState<string | null>(null);
  const [mcp, setMcp] = useState<McpStatus | null>(null);

  const sessionRef = useRef<{ id: string | null; externalSid: string | null }>({ id: null, externalSid: null });
  const streamingRef = useRef(false);

  const refreshTasks = useCallback(() => {
    void api.listTodos().then(setTodos);
    void api.listReminders(true).then(setReminders);
  }, []);

  const pushSystem = useCallback((text: string) => {
    setTurns((prev) => [
      ...prev,
      {
        id: -turnSeq++,
        session_id: '',
        role: 'system',
        content: text,
        attachments: [],
        status: 'done',
        created_at: Date.now(),
      },
    ]);
  }, []);

  /* ---------------- boot ---------------- */
  useEffect(() => {
    void api.getAppConfig().then((cfg) => {
      setConfig(cfg);
      setProviderId(cfg.agents_default || 'cc');
    });
    void api.getPets().then(setPets);
    void api.getProviderStatuses().then(setProviders);
    refreshTasks();
    void api.checkUpdate().then((s: UpdateStatus) => {
      if (s.state === 'available' && s.latest_version) setUpdateBadge(s.latest_version);
    });
    void api.getMcpStatus().then(setMcp);

    const unlisteners: Array<() => void> = [];
    void (async () => {
      unlisteners.push(
        await events.onReminder((p) => {
          setBanner({ id: p.id, message: p.message });
          refreshTasks();
        }),
      );
      unlisteners.push(
        await events.onMcpNotify((p) => {
          setToast(`⚡ ${p.message}`);
          setTimeout(() => setToast(null), 4000);
        }),
      );
      unlisteners.push(await events.onRefreshTasks(refreshTasks));
      unlisteners.push(
        await events.onUpdateStatus((s) => {
          if (s.state === 'available' && s.latest_version) {
            setUpdateBadge(s.latest_version);
          } else if (s.state === 'up_to_date' || s.state === 'not_configured' || s.state === 'error') {
            setUpdateBadge(null);
          }
        }),
      );
      // drops land on the pet window; it forwards the paths here
      unlisteners.push(
        await listen<string[]>('hud://dropped', (ev) => {
          void handleDrop(ev.payload);
        }),
      );
      unlisteners.push(
        await events.onOpenView((target) => {
          if (target === 'settings' || target === 'tasks' || target === 'doctor' || target === 'chat') {
            setView(target);
            if (target === 'settings') {
              void api.getAppConfig().then(setConfig);
              void api.getPets().then(setPets);
              void api.getProviderStatuses().then(setProviders);
            } else if (target === 'doctor') {
              void api.runDoctor().then(setDoctor);
            }
          }
        }),
      );
    })();
    return () => {
      for (const u of unlisteners) u();
    };
  }, []);

  async function handleDrop(paths: string[]) {
    if (!paths.length) return;
    try {
      const ctx = await api.feedFiles(paths);
      if (ctx.petpack) {
        const info = await api.installPetpack(ctx.petpack.path);
        const name = info.manifest?.name ?? info.manifest?.id ?? '皮肤';
        pushSystem(`📦 已安装皮肤包 ${name} — 托盘菜单或 /pet ${info.manifest?.id} 切换`);
        setView('chat');
        await api.showHud();
        return;
      }
      setFeed(ctx);
      setUnlocked(new Set());
      setView('chat');
      if (ctx.warning) pushSystem(`⚠ ${ctx.warning}`);
      await api.showHud();
    } catch (err) {
      pushSystem(`投喂失败: ${String(err)}`);
      await api.showHud();
    }
  }

  /* ---------------- sending ---------------- */
  const send = useCallback(
    async (text: string, promptOverride?: string) => {
      const prompt = (promptOverride ?? text).trim();
      if (!prompt || streamingRef.current) return;
      const atts: AttachmentInfo[] = feed?.attachments ?? [];
      const cwd = feed?.cwd ?? config?.path.replace(/\/config\.toml$/, '') ?? HOME_FALLBACK;
      const userTurn: ChatTurn = {
        id: -turnSeq++,
        session_id: sessionRef.current.id ?? '',
        role: 'user',
        content: promptOverride ? `${text}` : prompt,
        attachments: atts.map((a) => a.path),
        status: 'done',
        created_at: Date.now(),
      };
      const asstId = -turnSeq++;
      const asstTurn: ChatTurn = {
        id: asstId,
        session_id: sessionRef.current.id ?? '',
        role: 'assistant',
        content: '',
        attachments: [],
        status: 'streaming',
        created_at: Date.now(),
        streaming: true,
      };
      setTurns((prev) => [...prev, userTurn, asstTurn]);
      setHistory((h) => [prompt, ...h].slice(0, 50));
      streamingRef.current = true;
      setStreaming(true);

      const patch = (fn: (t: ChatTurn) => ChatTurn) =>
        setTurns((prev) => prev.map((t) => (t.id === asstId ? fn(t) : t)));

      try {
        const result: PromptResult = await api.sendPrompt(
          {
            provider: providerId,
            prompt,
            attachments: atts,
            cwd,
            external_sid: sessionRef.current.externalSid,
            session_id: sessionRef.current.id,
            unlocked: [...unlocked],
          },
          (ev) => {
            switch (ev.type) {
              case 'text_delta':
                patch((t) => ({ ...t, content: t.content + ev.delta }));
                break;
              case 'tool_activity':
                patch((t) => ({ ...t, toolLine: `${ev.tool} ${ev.target}`.trim() }));
                break;
              case 'session_started':
                sessionRef.current.id = ev.session_id;
                break;
              case 'completed':
                patch((t) => ({ ...t, streaming: false, status: 'done' }));
                break;
              case 'error':
                patch((t) => ({
                  ...t,
                  streaming: false,
                  status: 'error',
                  content: `${t.content ? `${t.content}\n\n` : ''}⚠ ${ev.message}${ev.hint ? `\n→ ${ev.hint}` : ''}`,
                }));
                break;
            }
          },
        );
        sessionRef.current = { id: result.session_id, externalSid: result.external_sid };
        patch((t) => ({ ...t, streaming: false, status: result.status === 'done' ? 'done' : result.status }));
      } catch (err) {
        patch((t) => ({
          ...t,
          streaming: false,
          status: 'error',
          content: `⚠ ${String(err)}`,
        }));
      } finally {
        streamingRef.current = false;
        setStreaming(false);
      }
    },
    [feed, providerId, unlocked, config],
  );

  const stop = useCallback(() => {
    if (sessionRef.current.id) void api.abortSession(sessionRef.current.id);
  }, []);

  const newSession = useCallback(() => {
    sessionRef.current = { id: null, externalSid: null };
    pushSystem('↺ 已开启新会话（下一次提问将不复用 --resume 上下文）');
  }, [pushSystem]);

  /* ---------------- slash commands ---------------- */
  const runUpdate = useCallback(async () => {
    try {
      const s = await api.checkUpdate();
      if (s.state === 'available' && s.latest_version) {
        pushSystem(`↑ v${s.latest_version} 可用，开始下载更新…\n${(s.notes ?? '').slice(0, 400)}`);
        const done = await api.installUpdate();
        if (done.state === 'error') pushSystem(`⚠ 更新失败: ${done.message}`);
      } else if (s.state === 'not_configured') {
        pushSystem('更新未配置：发布者尚未生成签名公钥（开发版无需更新）');
      } else if (s.state === 'up_to_date') {
        pushSystem(`✓ 已是最新版本 v${s.current_version}`);
      } else if (s.state === 'error') {
        pushSystem(`⚠ 检查更新失败: ${s.message}`);
      }
    } catch (err) {
      pushSystem(`⚠ 更新失败: ${String(err)}`);
    }
  }, [pushSystem]);

  const onSlashSubmit = useCallback(
    (raw: string) => {
      const handled = parseSlash(raw, {
        onSend: (text) => void send(text),
        onTodo: (content) => {
          setView('tasks');
          if (content) {
            void api.addTodo(content, feed?.cwd ?? null).then(refreshTasks);
          }
        },
        onReminder: (expr, message) => {
          void api
            .addReminder(expr, message)
            .then(refreshTasks)
            .then(() => pushSystem(`⏰ 已设置提醒：${expr} — ${message}`))
            .catch((err) => pushSystem(`⚠ ${String(err)}`));
          setView('tasks');
        },
        onDoctor: () => {
          setView('doctor');
          void api.runDoctor().then(setDoctor);
        },
        onSettings: () => {
          setView('settings');
          void api.getAppConfig().then(setConfig);
          void api.getPets().then(setPets);
          void api.getProviderStatuses().then(setProviders);
        },
        onUpdate: () => void runUpdate(),
        onHelp: () =>
          pushSystem(
            [
              '/t <内容>      添加待办（/t 直接回车打开清单）',
              '/r <时间> <内容>  提醒：25m · 2h · 17:30 · daily 09:00',
              '/settings      打开设置面板（/config 同效）',
              '/doctor        环境自检（PATH / CLI / SQLite / 更新源）',
              '/update        检查并安装更新',
              '/pet [id]      切换宠物皮肤',
              '/mcp           查看 Local MCP 状态',
              '/new           开启新会话 · /clear 清空投喂上下文',
              '拖拽文件到桌宠投喂 · Ctrl+Tab 切换 Agent · 1/2/3 快捷动作',
            ].join('\n'),
          ),
        onPet: (petId) => {
          if (petId) {
            void api
              .setActivePet(petId)
              .then((info) => pushSystem(`🐾 已切换到 ${info.manifest?.name ?? petId}`))
              .catch((err) => pushSystem(`⚠ ${String(err)}`));
          } else {
            void api.getPets().then((pets) =>
              pushSystem(
                pets
                  .map((p) =>
                    `${p.error ? '✗' : '○'} ${p.manifest?.id ?? '?'} — ${p.manifest?.name ?? p.error ?? ''}${
                      p.origin === 'user' ? ' (用户皮肤)' : ''
                    }`,
                  )
                  .join('\n') + '\n用法：/pet <id>',
              ),
            );
          }
        },
        onMcp: () => {
          void api.getMcpStatus().then((s) =>
            pushSystem(
              `Local MCP: ${s.enabled ? (s.running ? '✓ 运行中' : '未运行') : '已禁用'}\nURL: ${s.url ?? '-'}\nToken: ${s.token_path}\nTools: ${s.tools.join(', ')}`,
            ),
          );
        },
        onNewSession: newSession,
        onClearFeed: () => {
          setFeed(null);
          setUnlocked(new Set());
          pushSystem('✓ 已清空投喂上下文');
        },
      });
      if (!handled) pushSystem(`未知指令，/help 查看全部`);
    },
    [send, feed, newSession, pushSystem, refreshTasks, runUpdate],
  );

  /* ---------------- keyboard contract ---------------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
        e.preventDefault();
        const idx = providers.findIndex((p) => p.id === providerId);
        const next = providers[(idx + 1) % Math.max(1, providers.length)];
        if (next) {
          setProviderId(next.id);
          setToast(`agent → ${next.id}`);
          setTimeout(() => setToast(null), 1200);
        }
        return;
      }
      if (e.key === 'Escape') {
        if (banner) {
          void api.dismissReminder(banner.id);
          setBanner(null);
          refreshTasks();
          return;
        }
        if (view !== 'chat') {
          setView('chat');
          return;
        }
        if (streamingRef.current) {
          stop();
          return;
        }
        void api.hideHud();
        return;
      }
      if (view === 'tasks' && document.activeElement?.tagName !== 'INPUT') {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const list = todos;
          if (!list.length) return;
          const cur = selectedTodo ?? list[0].id;
          const idx = list.findIndex((t) => t.id === cur);
          const nextIdx =
            e.key === 'ArrowUp' ? Math.max(0, idx - 1) : Math.min(list.length - 1, idx + 1);
          const next = list[nextIdx];
          if (next) setSelectedTodo(next.id);
          return;
        }
        if (e.key === ' ' && selectedTodo != null) {
          e.preventDefault();
          void api.toggleTodo(selectedTodo).then(refreshTasks);
          return;
        }
        if ((e.key === 'd' || e.key === 'D') && selectedTodo != null) {
          e.preventDefault();
          void api.deleteTodo(selectedTodo).then(refreshTasks);
          return;
        }
        if (e.key === 'Enter' && selectedReminder != null) {
          e.preventDefault();
          void api.dismissReminder(selectedReminder).then(refreshTasks);
          setSelectedReminder(null);
          return;
        }
        if ((e.key === 's' || e.key === 'S') && selectedReminder != null) {
          e.preventDefault();
          void api.snoozeReminder(selectedReminder, 10).then(refreshTasks);
          return;
        }
      }
      if (view === 'chat' && feed && !input && /^[1-9]$/.test(e.key) && document.activeElement?.tagName !== 'INPUT') {
        const qa = (config?.quick_actions ?? []).find((q: QuickAction) => q.key === e.key);
        if (qa) {
          e.preventDefault();
          void send(qa.prompt, `${qa.label}：${qa.prompt}`);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [banner, view, todos, selectedTodo, selectedReminder, providers, providerId, feed, input, config, stop, refreshTasks, send]);

  /* ---------------- render ---------------- */
  const hint = feed
    ? `@${feed.attachments.length} 个文件 · cwd ${feed.cwd.replace(/^\/Users\/[^/]+/, '~')} · 1/2/3 快捷动作`
    : (config ? `Alt+Space 唤出/收起 · Esc 隐藏 · 当前 ${config.active_pet}` : null);

  const openTab = useCallback((next: View) => {
    setView(next);
    if (next === 'doctor') {
      void api.runDoctor().then(setDoctor);
    } else if (next === 'settings') {
      void api.getAppConfig().then(setConfig);
      void api.getPets().then(setPets);
      void api.getProviderStatuses().then(setProviders);
    } else if (next === 'tasks') {
      refreshTasks();
    }
  }, [refreshTasks]);

  const saveSettings = useCallback(async (patch: SettingsUpdate) => {
    const updated = await api.updateSettings(patch);
    setConfig(updated);
    if (patch.agents_default) setProviderId(updated.agents_default);
    void api.getProviderStatuses().then(setProviders);
    setToast('✓ 设置已保存');
    setTimeout(() => setToast(null), 1500);
  }, []);

  const pendingTodos = todos.filter((t) => !t.done).length;
  const qa = config?.quick_actions ?? [];

  return (
    <div class="hud-shell hud-anim flex h-full w-full flex-col overflow-hidden">
      {/* Minimalist geek top navigation bar (drag empty area to move HUD) */}
      <div
        class="flex h-7 shrink-0 cursor-grab items-center justify-between border-b border-[#1a212b] bg-[#0b0f14]/90 px-2.5 text-[11px] active:cursor-grabbing"
        onMouseDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
            void api.startHudDrag();
          }
        }}
      >
        <div class="flex items-center gap-1">
          {(
            [
              ['chat', '对话'],
              ['tasks', pendingTodos > 0 ? `待办 (${pendingTodos})` : '待办'],
              ['doctor', '诊断'],
              ['settings', '设置'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              class={`rounded px-2 py-0.5 transition-colors ${
                view === id
                  ? 'bg-[#17202b] text-[#e6edf3]'
                  : 'text-[#6e7b8b] hover:text-[#c9d3df]'
              }`}
              onClick={() => openTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div class="flex items-center gap-2">
          {mcp?.running && (
            <span class="font-mono text-[9.5px] text-[#4a5560]">
              mcp :{mcp.url?.split(':').pop()}
            </span>
          )}
          <button
            class="rounded px-1 text-[#5c6875] hover:text-[#e6edf3]"
            title="收起 (Esc)"
            onClick={() => void api.hideHud()}
          >
            ✕
          </button>
        </div>
      </div>

      {banner && (
        <div class="flex items-center gap-2 border-b border-[#3a3320] bg-[#1e1a10] px-3 py-1.5 text-[12px] text-[#e5b567]">
          <span>⏰</span>
          <span class="flex-1 truncate">{banner.message}</span>
          <button
            class="rounded border border-[#3a3320] px-1.5 py-0.5 text-[10px] hover:bg-[#2e2918]"
            onClick={() => {
              void api.dismissReminder(banner.id);
              setBanner(null);
              refreshTasks();
            }}
          >
            Enter 知道了
          </button>
          <button
            class="rounded border border-[#3a3320] px-1.5 py-0.5 text-[10px] hover:bg-[#2e2918]"
            onClick={() => {
              void api.snoozeReminder(banner.id, 10);
              setBanner(null);
              refreshTasks();
            }}
          >
            S 延后10m
          </button>
        </div>
      )}

      {view === 'chat' && <ChatView turns={turns} attachments={feed?.attachments ?? []} onUnlock={(path) => setUnlocked((prev) => new Set([...prev, path]))} />}
      {view === 'tasks' && (
        <TaskView
          todos={todos}
          reminders={reminders}
          selectedTodo={selectedTodo}
          selectedReminder={selectedReminder}
          onSelectTodo={(id) => {
            setSelectedTodo(id);
            setSelectedReminder(null);
          }}
          onSelectReminder={(id) => {
            setSelectedReminder(id);
            setSelectedTodo(null);
          }}
          onClearDone={() => void api.clearDoneTodos().then(refreshTasks)}
        />
      )}
      {view === 'doctor' && (doctor ? <DoctorView sections={doctor.sections} /> : <div class="p-3 text-[12px] text-[#5c6875]">诊断中…</div>)}
      {view === 'settings' &&
        (config ? (
          <SettingsView
            config={config}
            pets={pets}
            providers={providers}
            onSave={saveSettings}
            onOpenConfig={() => void api.openConfigFile()}
            onRefreshProviders={() => {
              void api.getProviderStatuses().then(setProviders);
              setToast('已重新检测 CLI');
              setTimeout(() => setToast(null), 1200);
            }}
          />
        ) : (
          <div class="p-3 text-[12px] text-[#5c6875]">加载设置中…</div>
        ))}

      <StatusBar
        providerId={providerId}
        providers={providers}
        onSwitchProvider={setProviderId}
        streaming={streaming}
        onStop={stop}
        cwd={feed?.cwd ?? null}
        cwdWarning={feed?.warning ?? null}
        onNewSession={newSession}
        quickActions={qa}
        onQuickAction={(a) => void send(a.prompt, `${a.label}：${a.prompt}`)}
        attachmentsCount={feed?.attachments.length ?? 0}
        updateBadge={updateBadge}
        onUpdate={() => void runUpdate()}
      />

      <CommandInput
        value={input}
        onInput={setInput}
        onSubmit={onSlashSubmit}
        history={history}
        hint={hint}
        disabled={streaming}
      />

      {toast && (
        <div class="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 rounded border border-[#232b36] bg-[#161b23] px-3 py-1 text-[11px] text-[#9ecbff]">
          {toast}
        </div>
      )}
    </div>
  );
}
