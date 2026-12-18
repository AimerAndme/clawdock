/**
 * Typed invoke/event wrappers for the HUD. Argument keys use the exact
 * Rust-side names (snake_case struct fields, camelCase command params).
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

export const api = {
  getAppConfig: () => invoke<AppConfigView>('get_app_config'),
  updateSettings: (patch: SettingsUpdate) => invoke<AppConfigView>('update_settings', { patch }),
  setProviderModel: (providerId: string, model: string) =>
    invoke<AppConfigView>('set_provider_model', { providerId, model }),
  openConfigFile: () => invoke<void>('open_config_file'),
  setSleep: (sleep: boolean) => invoke<void>('set_sleep', { sleep }),
  getPets: () => invoke<PetInfo[]>('get_pets'),
  getActivePet: () => invoke<PetInfo>('get_active_pet'),
  setActivePet: (petId: string) => invoke<PetInfo>('set_active_pet', { petId }),
  installPetpack: (path: string) => invoke<PetInfo>('install_petpack', { path }),
  getProviderStatuses: () => invoke<ProviderStatus[]>('get_provider_statuses'),
  refreshProviderModels: (providerId: string | null) =>
    invoke<ProviderStatus[]>('refresh_provider_models', { providerId }),
  feedFiles: (paths: string[]) => invoke<FeedContext>('feed_files', { paths }),
  sendPrompt: (req: PromptPayload, onEvent: (ev: AgentStreamEvent) => void) => {
    const channel = new Channel<AgentStreamEvent>();
    channel.onmessage = onEvent;
    return invoke<PromptResult>('send_prompt', { req, onEvent: channel });
  },
  abortSession: (sessionId: string) => invoke<boolean>('abort_session', { sessionId }),
  listSessions: (provider: string | null, limit: number) =>
    invoke<SessionInfo[]>('list_sessions', { provider, limit }),
  listTodos: () => invoke<Todo[]>('list_todos'),
  addTodo: (content: string, contextPath: string | null) =>
    invoke<number>('add_todo', { content, contextPath }),
  toggleTodo: (id: number) => invoke<void>('toggle_todo', { id }),
  deleteTodo: (id: number) => invoke<void>('delete_todo', { id }),
  clearDoneTodos: () => invoke<void>('clear_done_todos'),
  listReminders: (includeDone: boolean) => invoke<Reminder[]>('list_reminders', { includeDone }),
  addReminder: (expr: string, message: string) => invoke<Reminder>('add_reminder', { expr, message }),
  dismissReminder: (id: number) => invoke<void>('dismiss_reminder', { id }),
  snoozeReminder: (id: number, minutes: number) =>
    invoke<void>('snooze_reminder', { id, minutes }),
  hideHud: () => invoke<void>('hide_hud'),
  showHud: () => invoke<void>('show_hud'),
  startHudDrag: () => invoke<void>('start_hud_drag'),
  runDoctor: () => invoke<DoctorReport>('run_doctor'),
  checkUpdate: () => invoke<UpdateStatus>('check_update'),
  installUpdate: () => invoke<UpdateStatus>('install_update'),
  getMcpStatus: () => invoke<McpStatus>('get_mcp_status'),
  copyText: (text: string) => invoke<void>('copy_text', { text }),
};

export const events = {
  onReminder: (fn: (p: { id: number; message: string; trigger_at: number }) => void): Promise<UnlistenFn> =>
    listen<{ id: number; message: string; trigger_at: number }>('hud://reminder', (ev) => fn(ev.payload)),
  onMcpNotify: (fn: (p: { message: string; state: string }) => void): Promise<UnlistenFn> =>
    listen<{ message: string; state: string }>('hud://mcp-notify', (ev) => fn(ev.payload)),
  onRefreshTasks: (fn: () => void): Promise<UnlistenFn> =>
    listen('hud://refresh-tasks', () => fn()),
  onUpdateStatus: (fn: (s: UpdateStatus) => void): Promise<UnlistenFn> =>
    listen<UpdateStatus>('update://status', (ev) => fn(ev.payload)),
  onOpenView: (fn: (view: string) => void): Promise<UnlistenFn> =>
    listen<string>('hud://open-view', (ev) => fn(ev.payload)),
};

export type { QuickAction };
