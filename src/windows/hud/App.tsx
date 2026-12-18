/**
 * HUD App: chat / tasks / doctor views, drag-feed context, slash commands,
 * reminder banner, update badge, MCP toasts. Esc / Ctrl+Tab contract lives
 * here so it works no matter which element holds focus.
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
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
  SessionInfo,
  SettingsUpdate,
  Todo,
  UpdateStatus,
} from '../../shared/types';
import { api, events, type PromptResult } from './api';
import { AttachmentCapsule, ChatView, StatusBar, type ChatTurn } from './ChatView';
import { TaskView } from './TaskView';
import { DoctorView } from './DoctorView';
import { SettingsView } from './SettingsView';
import { CommandInput, parseSlash } from './CommandInput';
import { IconBell, IconInfo, IconX, IconZap } from './icons';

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
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [petScale, setPetScaleState] = useState(1);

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

  /** Restore a stored session's transcript into the live view. */
  const adoptSession = useCallback((s: SessionInfo): ChatTurn[] => {
    sessionRef.current = { id: s.id, externalSid: s.external_sid || null };
    return s.messages.map((m) => ({
      ...m,
      status: m.status === 'streaming' ? ('aborted' as const) : m.status,
      streaming: false,
    }));
  }, []);

  const refreshSessions = useCallback(() => {
    void api
      .listSessions(null, 10)
      .then(setSessions)
      .catch(() => undefined);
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
    void api.getPetScale().then(setPetScaleState).catch(() => undefined);
    void api.checkUpdate().then((s: UpdateStatus) => {
      if (s.state === 'available' && s.latest_version) setUpdateBadge(s.latest_version);
    });
    void api.getMcpStatus().then(setMcp);
    // restore the most recent session (if any) so a restart keeps context
    void api
      .listSessions(null, 10)
      .then((list) => {
        setSessions(list);
        const latest = list[0];
        if (latest && latest.messages.length) {
          setTurns(adoptSession(latest));
          pushSystem(`已恢复上次会话（${latest.messages.length} 条消息），/new 或状态栏可开启新会话`);
        }
      })
      .catch(() => undefined);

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
          setToast(p.message);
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
        await events.onDropped((paths) => {
          void handleDrop(paths);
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
        pushSystem(`已安装皮肤包 ${name}，可在托盘菜单切换，或输入 /pet ${info.manifest?.id} 切换`);
        setView('chat');
        await api.showHud();
        return;
      }
      setFeed(ctx);
      setUnlocked(new Set());
      setView('chat');
      if (ctx.warning) pushSystem(`注意：${ctx.warning}`);
      await api.showHud();
    } catch (err) {
      pushSystem(`投喂失败：${String(err)}`);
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
                  content: `${t.content ? `${t.content}\n\n` : ''}${ev.message}${ev.hint ? `\n提示：${ev.hint}` : ''}`,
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
          content: String(err),
        }));
      } finally {
        streamingRef.current = false;
        setStreaming(false);
        refreshSessions();
      }
    },
    [feed, providerId, unlocked, config, refreshSessions],
  );

  const stop = useCallback(() => {
    if (sessionRef.current.id) void api.abortSession(sessionRef.current.id);
  }, []);

  /* ---------------- model switching ---------------- */
  const setModel = useCallback(
    (model: string) => {
      void (async () => {
        try {
          const cfg = await api.setProviderModel(providerId, model);
          setConfig(cfg);
          setProviders(await api.getProviderStatuses());
          pushSystem(
            model
              ? `${providerId} 模型已切换为 ${model}（下一问生效）`
              : `${providerId} 已恢复默认模型（跟随 CLI 配置）`,
          );
        } catch (err) {
          pushSystem(`切换模型失败：${String(err)}`);
        }
      })();
    },
    [providerId, pushSystem],
  );

  /* ---------------- dynamic model refresh ---------------- */
  const [refreshingModels, setRefreshingModels] = useState(false);
  const refreshModels = useCallback(
    async (pid: string | null) => {
      if (refreshingModels) return;
      setRefreshingModels(true);
      try {
        const statuses = await api.refreshProviderModels(pid ?? providerId);
        setProviders(statuses);
        setToast('模型列表已刷新');
        setTimeout(() => setToast(null), 1500);
      } catch (err) {
        pushSystem(`刷新模型列表失败：${String(err)}`);
      } finally {
        setRefreshingModels(false);
      }
    },
    [refreshingModels, providerId, pushSystem],
  );

  const newSession = useCallback(() => {
    sessionRef.current = { id: null, externalSid: null };
    pushSystem('已开启新会话，下一次提问不再复用上下文');
  }, [pushSystem]);

  /** Switch the live transcript to a stored session and keep it resumable. */
  const pickSession = useCallback(
    (id: string) => {
      const target = sessions.find((s) => s.id === id);
      if (!target) return;
      setView('chat');
      if (!target.messages.length) {
        sessionRef.current = { id: target.id, externalSid: target.external_sid || null };
        pushSystem(`已切换会话：${target.title || target.cwd}（暂无消息记录）`);
        return;
      }
      setTurns(adoptSession(target));
      pushSystem(`已切换会话：${target.title || target.cwd}（${target.messages.length} 条消息）`);
    },
    [sessions, adoptSession, pushSystem],
  );

  /** Pet size tier: resize + persist through the backend (ui-state.json). */
  const applyPetScale = useCallback((scale: number) => {
    setPetScaleState(scale);
    void api.setPetSize(260 * scale, 240 * scale).catch((err) => console.error('set_pet_size failed', err));
  }, []);

  /* ---------------- slash commands ---------------- */
  const runUpdate = useCallback(async () => {
    try {
      const s = await api.checkUpdate();
      if (s.state === 'available' && s.latest_version) {
        pushSystem(`v${s.latest_version} 可用，开始下载更新\n${(s.notes ?? '').slice(0, 400)}`);
        const done = await api.installUpdate();
        if (done.state === 'error') pushSystem(`更新失败：${done.message}`);
      } else if (s.state === 'not_configured') {
        pushSystem('更新未配置：发布者尚未生成签名公钥（开发版无需更新）');
      } else if (s.state === 'up_to_date') {
        pushSystem(`已是最新版本 v${s.current_version}`);
      } else if (s.state === 'error') {
        pushSystem(`检查更新失败：${s.message}`);
      }
    } catch (err) {
      pushSystem(`更新失败：${String(err)}`);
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
            .then(() => pushSystem(`已设置提醒：${expr}，${message}`))
            .catch((err) => pushSystem(String(err)));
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
              '/r <时间> <内容>  提醒：25m、2h、17:30 或 daily 09:00',
              '/model [名称]  查看/切换当前 Agent 模型（refresh 刷新列表，default 恢复默认）',
              '/settings      打开设置面板（/config 同效）',
              '/doctor        环境自检（PATH / CLI / SQLite / 更新源）',
              '/update        检查并安装更新',
              '/pet [id]      切换宠物皮肤',
              '/mcp           查看 Local MCP 状态',
              '/new           开启新会话（/clear 清空投喂上下文）',
              '拖拽文件到桌宠投喂，Ctrl+Tab 切换 Agent，1/2/3 快捷动作',
            ].join('\n'),
          ),
        onPet: (petId) => {
          if (petId) {
            void api
              .setActivePet(petId)
              .then((info) => pushSystem(`已切换到 ${info.manifest?.name ?? petId}`))
              .catch((err) => pushSystem(String(err)));
          } else {
            void api.getPets().then((allPets) =>
              pushSystem(
                allPets
                  .map((p) =>
                    `${p.error ? '不可用' : '可用'} ${p.manifest?.id ?? '?'} ${p.manifest?.name ?? p.error ?? ''}${
                      p.origin === 'user' ? '（用户皮肤）' : ''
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
              `Local MCP: ${s.enabled ? (s.running ? '运行中' : '未运行') : '已禁用'}\nURL: ${s.url ?? '-'}\nToken: ${s.token_path}\nTools: ${s.tools.join(', ')}`,
            ),
          );
        },
        onModel: (name) => {
          const st = providers.find((p) => p.id === providerId);
          const cur = st?.model ?? '';
          if (!name) {
            const lines = [
              `Agent ${providerId} 当前模型：${cur || '默认（跟随 CLI 配置）'}`,
              ...(st?.model_options ?? []).map(
                (o) =>
                  `${o.id === cur ? '●' : '○'} ${o.label !== o.id ? `${o.label} (${o.id})` : o.id}`,
              ),
              '用法：/model <名称> 立即切换 · /model refresh 刷新本机模型列表 · /model default 恢复默认',
            ];
            pushSystem(lines.join('\n'));
          } else if (name === 'default') {
            setModel('');
          } else if (name === 'refresh') {
            void refreshModels(providerId);
          } else {
            setModel(name);
          }
        },
        onNewSession: newSession,
        onClearFeed: () => {
          setFeed(null);
          setUnlocked(new Set());
          pushSystem('已清空投喂上下文');
        },
      });
      if (!handled) pushSystem(`未知指令，/help 查看全部`);
    },
    [send, feed, newSession, providers, providerId, setModel, refreshModels, pushSystem, refreshTasks, runUpdate],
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
          setToast(`Agent 已切换：${next.id}`);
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
    ? `已附加 ${feed.attachments.length} 个文件，工作目录 ${feed.cwd.replace(/^\/Users\/[^/]+/, '~')}，按 1/2/3 执行快捷动作`
    : (config ? `Alt+Space 唤出，Esc 隐藏，当前宠物 ${config.active_pet}` : null);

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
    setToast('设置已保存');
    setTimeout(() => setToast(null), 1500);
  }, []);

  const pendingTodos = todos.filter((t) => !t.done).length;
  const qa = config?.quick_actions ?? [];

  return (
    <div class="hud-shell hud-anim relative flex h-full w-full flex-col overflow-hidden">
      <div
        class="topbar"
        onMouseDown={(e) => {
          // drag the empty chrome to move the HUD window (buttons excluded)
          if (e.button === 0 && !(e.target as HTMLElement).closest('button')) {
            void api.startHudDrag();
          }
        }}
      >
        <div class="tabs" role="tablist" aria-label="视图切换">
          {(
            [
              ['chat', '对话', 0],
              ['tasks', '待办', pendingTodos],
              ['doctor', '诊断', 0],
              ['settings', '设置', 0],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              role="tab"
              aria-selected={view === id}
              class={`tab ${view === id ? 'is-active' : ''}`}
              onClick={() => openTab(id)}
            >
              {label}
              {count > 0 && <span class="tab-count">{count}</span>}
            </button>
          ))}
        </div>
        <div class="topbar-right">
          {mcp?.running && (
            <span class="mcp-chip" title={`Local MCP ${mcp.url ?? ''}`}>
              <IconZap size={12} />
              {mcp.url?.split(':').pop()}
            </span>
          )}
          <button
            class="icon-btn"
            title="收起（Esc）"
            aria-label="收起面板"
            onClick={() => void api.hideHud()}
          >
            <IconX size={14} />
          </button>
        </div>
      </div>

      {banner && (
        <div class="remind-banner" role="status">
          <IconBell size={15} />
          <span class="remind-msg">{banner.message}</span>
          <button
            class="banner-btn"
            onClick={() => {
              void api.dismissReminder(banner.id);
              setBanner(null);
              refreshTasks();
            }}
          >
            <kbd>Enter</kbd>知道了
          </button>
          <button
            class="banner-btn"
            onClick={() => {
              void api.snoozeReminder(banner.id, 10);
              setBanner(null);
              refreshTasks();
            }}
          >
            <kbd>S</kbd>延后 10 分钟
          </button>
        </div>
      )}

      {view === 'chat' && (
        <ChatView
          turns={turns}
          attachments={feed?.attachments ?? []}
          onUnlock={(path) => setUnlocked((prev) => new Set([...prev, path]))}
          onCmd={(cmd) => onSlashSubmit(cmd)}
        />
      )}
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
          onToggleTodo={(id) => void api.toggleTodo(id).then(refreshTasks)}
          onDeleteTodo={(id) => void api.deleteTodo(id).then(refreshTasks)}
          onDismissReminder={(id) => void api.dismissReminder(id).then(refreshTasks)}
          onSnoozeReminder={(id) => void api.snoozeReminder(id, 10).then(refreshTasks)}
          onClearDone={() => void api.clearDoneTodos().then(refreshTasks)}
        />
      )}
      {view === 'doctor' && (doctor ? <DoctorView sections={doctor.sections} /> : <div class="loading-note">诊断中…</div>)}
      {view === 'settings' &&
        (config ? (
          <SettingsView
            config={config}
            pets={pets}
            providers={providers}
            petScale={petScale}
            onSetPetScale={applyPetScale}
            onSave={saveSettings}
            onOpenConfig={() => void api.openConfigFile()}
            onRefreshProviders={async () => {
              try {
                const statuses = await api.refreshProviderModels(null);
                setProviders(statuses);
                setConfig(await api.getAppConfig());
                setToast('已重新检测 CLI 与模型列表');
              } catch (err) {
                setToast(`检测失败：${String(err)}`);
              }
              setTimeout(() => setToast(null), 1500);
            }}
          />
        ) : (
          <div class="loading-note">加载设置中…</div>
        ))}

      {/* pending-feed preview bar: inspect, unlock or drop attachments pre-send */}
      {view === 'chat' && feed && feed.attachments.length > 0 && (
        <div class="feed-bar">
          {feed.attachments.map((a) => (
            <AttachmentCapsule
              key={a.path}
              a={a}
              onUnlock={(path) => setUnlocked((prev) => new Set([...prev, path]))}
              onRemove={() =>
                setFeed((f) => {
                  if (!f) return f;
                  const atts = f.attachments.filter((x) => x.path !== a.path);
                  return atts.length ? { ...f, attachments: atts } : null;
                })
              }
            />
          ))}
        </div>
      )}

      {view === 'chat' && (
        <StatusBar
          providerId={providerId}
          providers={providers}
          onSwitchProvider={setProviderId}
          model={providers.find((p) => p.id === providerId)?.model ?? ''}
          modelOptions={providers.find((p) => p.id === providerId)?.model_options ?? []}
          onSetModel={setModel}
          onRefreshModels={() => void refreshModels(providerId)}
          refreshingModels={refreshingModels}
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
          sessions={sessions}
          activeSessionId={sessionRef.current.id}
          onPickSession={pickSession}
        />
      )}

      <CommandInput
        value={input}
        onInput={setInput}
        onSubmit={onSlashSubmit}
        history={history}
        hint={hint}
        disabled={streaming}
      />

      {toast && (
        <div class="toast" role="status">
          <IconInfo size={13} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
