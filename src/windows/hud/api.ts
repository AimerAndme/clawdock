/**
 * Typed invoke/event wrappers for the HUD. Argument keys use the exact
 * Rust-side names (snake_case struct fields, camelCase command params).
 *
 * Outside a Tauri webview every call resolves with a lightweight read-only
 * fallback instead of rejecting, so the HUD never hangs in a loading state
 * when opened as a plain browser page (visual regression / dev preview).
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AgentStreamEvent,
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
import { isTauri, PREVIEW_PET } from '../../shared/preview';

export interface PromptResult {
  session_id: string;
  external_sid: string | null;
  status: 'done' | 'error' | 'aborted';
}

export interface PromptPayload {
  provider: string;
  prompt: string;
  attachments: AttachmentInfo[];
  cwd: string;
  external_sid: string | null;
  session_id: string | null;
  unlocked: string[];
}

const IN_TAURI = isTauri();

/** invoke() in Tauri, resolved fallback in a plain browser. */
function inv<T>(cmd: string, args: Record<string, unknown>, fallback: T): Promise<T> {
  if (!IN_TAURI) return Promise.resolve(fallback);
  return invoke<T>(cmd, args);
}

/** listen() in Tauri, a no-op unlisten in a plain browser. */
function sub<T>(event: string, fn: (payload: T) => void): Promise<UnlistenFn> {
  if (!IN_TAURI) return Promise.resolve(() => undefined);
  return listen<T>(event, (ev) => fn(ev.payload));
}

const PREVIEW_CONFIG: AppConfigView = {
  path: '(浏览器预览模式)',
  schema_version: 1,
  active_pet: PREVIEW_PET.manifest.id,
  eye_tracking: true,
  sleep: false,
  agents_default: 'cc',
  permission_mode: 'read_only',
  quick_actions: [],
  hotkey: 'Alt+Space',
  github_proxy: '',
  mcp_enabled: false,
  mcp_port: 7717,
  providers: [],
};

const PREVIEW_DOCTOR: DoctorReport = {
  generated_at: Date.now(),
  version: 'preview',
  sections: [
    {
      title: '浏览器预览',
      lines: [{ label: '模式', value: '非 Tauri 环境，仅展示只读降级数据', status: 'info' }],
    },
  ],
};

const PREVIEW_UPDATE: UpdateStatus = {
  state: 'not_configured',
  current_version: '0.0.0',
  latest_version: null,
  notes: null,
  progress: null,
  message: null,
};

export const api = {
  getAppConfig: () => inv<AppConfigView>('get_app_config', {}, PREVIEW_CONFIG),
  updateSettings: (patch: SettingsUpdate) =>
    inv<AppConfigView>('update_settings', { patch }, PREVIEW_CONFIG),
  setProviderModel: (providerId: string, model: string) =>
    inv<AppConfigView>('set_provider_model', { providerId, model }, PREVIEW_CONFIG),
  openConfigFile: () => inv<void>('open_config_file', {}, undefined),
  setSleep: (sleep: boolean) => inv<void>('set_sleep', { sleep }, undefined),
  getPets: () => inv<PetInfo[]>('get_pets', {}, [PREVIEW_PET]),
  getActivePet: () => inv<PetInfo>('get_active_pet', {}, PREVIEW_PET),
  setActivePet: (petId: string) => inv<PetInfo>('set_active_pet', { petId }, PREVIEW_PET),
  installPetpack: (path: string) => inv<PetInfo>('install_petpack', { path }, PREVIEW_PET),
  getProviderStatuses: () => inv<ProviderStatus[]>('get_provider_statuses', {}, []),
  refreshProviderModels: (providerId: string | null) =>
    inv<ProviderStatus[]>('refresh_provider_models', { providerId }, []),
  feedFiles: (paths: string[]): Promise<FeedContext> =>
    inv<FeedContext>('feed_files', { paths }, {
      attachments: [],
      cwd: '~',
      cwd_kind: 'parent',
      git_root: null,
      warning: '浏览器预览模式：投喂不可用',
      petpack: null,
    }),
  sendPrompt: (req: PromptPayload, onEvent: (ev: AgentStreamEvent) => void): Promise<PromptResult> => {
    if (!IN_TAURI) {
      onEvent({ type: 'text_delta', delta: '浏览器预览模式：未连接本地 Agent CLI，此回复仅为占位。' });
      onEvent({ type: 'completed', external_sid: null, duration_ms: 0 });
      return Promise.resolve({ session_id: 'preview', external_sid: null, status: 'done' });
    }
    const channel = new Channel<AgentStreamEvent>();
    channel.onmessage = onEvent;
    return invoke<PromptResult>('send_prompt', { req, onEvent: channel });
  },
  abortSession: (sessionId: string) => inv<boolean>('abort_session', { sessionId }, false),
  listSessions: (provider: string | null, limit: number) =>
    inv<SessionInfo[]>('list_sessions', { provider, limit }, []),
  listTodos: () => inv<Todo[]>('list_todos', {}, []),
  addTodo: (content: string, contextPath: string | null) =>
    inv<number>('add_todo', { content, contextPath }, -1),
  toggleTodo: (id: number) => inv<void>('toggle_todo', { id }, undefined),
  deleteTodo: (id: number) => inv<void>('delete_todo', { id }, undefined),
  clearDoneTodos: () => inv<void>('clear_done_todos', {}, undefined),
  listReminders: (includeDone: boolean) => inv<Reminder[]>('list_reminders', { includeDone }, []),
  addReminder: (expr: string, message: string) =>
    inv<Reminder>('add_reminder', { expr, message }, {
      id: -1,
      message,
      trigger_at: Date.now(),
      cron_expr: null,
      status: 'pending',
      created_at: Date.now(),
    }),
  dismissReminder: (id: number) => inv<void>('dismiss_reminder', { id }, undefined),
  snoozeReminder: (id: number, minutes: number) =>
    inv<void>('snooze_reminder', { id, minutes }, undefined),
  hideHud: () => inv<void>('hide_hud', {}, undefined),
  showHud: () => inv<void>('show_hud', {}, undefined),
  startHudDrag: () => inv<void>('start_hud_drag', {}, undefined),
  getPetScale: () => inv<number>('get_pet_scale', {}, 1),
  setPetSize: (width: number, height: number) =>
    inv<void>('set_pet_size', { width, height }, undefined),
  runDoctor: () => inv<DoctorReport>('run_doctor', {}, PREVIEW_DOCTOR),
  checkUpdate: () => inv<UpdateStatus>('check_update', {}, PREVIEW_UPDATE),
  installUpdate: () => inv<UpdateStatus>('install_update', {}, PREVIEW_UPDATE),
  getMcpStatus: () =>
    inv<McpStatus>('get_mcp_status', {}, {
      enabled: false,
      running: false,
      url: null,
      token_path: '-',
      tools: [],
    }),
  copyText: (text: string): Promise<void> => {
    if (!IN_TAURI) {
      return navigator.clipboard?.writeText(text) ?? Promise.resolve();
    }
    return invoke<void>('copy_text', { text });
  },
};

export const events = {
  onReminder: (fn: (p: { id: number; message: string; trigger_at: number }) => void) =>
    sub<{ id: number; message: string; trigger_at: number }>('hud://reminder', fn),
  onMcpNotify: (fn: (p: { message: string; state: string }) => void) =>
    sub<{ message: string; state: string }>('hud://mcp-notify', fn),
  onRefreshTasks: (fn: () => void) => sub<unknown>('hud://refresh-tasks', fn),
  onUpdateStatus: (fn: (s: UpdateStatus) => void) => sub<UpdateStatus>('update://status', fn),
  onOpenView: (fn: (view: string) => void) => sub<string>('hud://open-view', fn),
  onDropped: (fn: (paths: string[]) => void) => sub<string[]>('hud://dropped', fn),
};

export { isTauri };
export type { QuickAction };
