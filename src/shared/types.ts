/**
 * Contracts shared by the pet stage, the HUD and the Rust core.
 *
 * Every shape here mirrors a Rust `#[derive(Serialize)]` type 1:1 (snake_case),
 * so renaming a field on either side is a compile-time error on the other.
 */

/* ------------------------------------------------------------------ */
/* Pets                                                                */
/* ------------------------------------------------------------------ */

export type EngineType = 'svg-rig-2d' | 'rive-2d' | 'sprite-2d' | 'three-3d';

/** The seven core behaviour states of the pet (TECHNICAL_DESIGN.md §2.1). */
export type PetState =
  | 'idle' // breathing, blinking, occasional micro-actions
  | 'drag_hover' // a file drag is approaching: ears up, mouth open
  | 'thinking' // Agent is analysing / streaming
  | 'done' // analysis finished (transient)
  | 'error' // CLI failed (transient)
  | 'remind' // todo / reminder fired
  | 'sleep'; // do-not-disturb

export const PET_STATES: readonly PetState[] = [
  'idle',
  'drag_hover',
  'thinking',
  'done',
  'error',
  'remind',
  'sleep',
];

/** Built-in parametric rigs a zero-asset skin can be derived from. */
export type RigName = 'siamese-cat' | 'guangxi-dog';

/** Palette + proportions of an `svg-rig-2d` pet. Skins override any subset. */
export interface RigParams {
  coat: string;
  coatShade: string;
  belly: string;
  point: string;
  pointSoft: number;
  mask: 'radial' | 'bridge' | 'none';
  innerEar: string;
  earTip: string;
  eyeIris: string;
  eyeIrisDeep: string;
  eyeRim: string;
  pupil: string;
  nose: string;
  mouth: string;
  tongue: string;
  blush: string;
  whisker: string;
  earKind: 'pointed' | 'erect' | 'semi-fold';
  earScale: number;
  tail: 'slink' | 'curl';
  chub: number;
  browDots: boolean;
  tongueOut: number;
}

export interface PetManifest {
  format: 'petpack@1';
  id: string;
  name: string;
  engine: EngineType;
  version?: string;
  author?: string;
  description?: string;
  /** svg-rig-2d only: built-in rig this skin is parameterised from. */
  rig?: RigName;
  /** svg-rig-2d only: overrides merged over the base rig's params. */
  params?: Partial<RigParams>;
  /** sprite-2d only: frame file names per state. */
  frames?: Record<string, string[]>;
}

export type PetOrigin = 'builtin' | 'user';

export interface PetInfo {
  manifest: PetManifest;
  origin: PetOrigin;
  /** Absolute directory of a user skin, `null` for built-ins. */
  dir: string | null;
  error: string | null;
}

/* ------------------------------------------------------------------ */
/* Agents                                                              */
/* ------------------------------------------------------------------ */

/**
 * High-frequency stream contract (TECHNICAL_DESIGN.md §6.5).
 * Delivered over a dedicated `tauri::ipc::Channel`, never a global `emit`.
 */
export type AgentStreamEvent =
  | { type: 'session_started'; session_id: string; provider: string; cwd: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_activity'; tool: string; target: string }
  | { type: 'completed'; external_sid: string | null; duration_ms: number }
  | { type: 'error'; code: string; message: string; hint: string | null };

export type AttachmentKind = 'text' | 'binary' | 'image' | 'large' | 'dir';

export interface AttachmentInfo {
  path: string;
  display: string;
  kind: AttachmentKind;
  is_dir: boolean;
  size: number;
  /** Text line count (text files only). */
  lines: number | null;
  /** Head summary (first lines) for files that are passed by reference only. */
  summary: string | null;
  sensitive: boolean;
  reason: string | null;
}

export type CwdKind = 'git' | 'parent' | 'common';

export interface PetPackHit {
  path: string;
  is_zip: boolean;
}

export interface FeedContext {
  attachments: AttachmentInfo[];
  cwd: string;
  cwd_kind: CwdKind;
  git_root: string | null;
  /** Cross-repo / no-git note shown in the HUD top bar. */
  warning: string | null;
  /** Set when the dropped item is a skin pack and was installed instead of fed. */
  petpack: PetPackHit | null;
}

export type Adapter =
  | 'claude-stream-json'
  | 'codex-jsonl'
  | 'acp-stdio'
  | 'cli-stream'
  | 'custom';

/** One switchable model: hand-written in config.toml or dynamically probed. */
export interface ModelOption {
  id: string;
  label: string;
}

export interface ProviderStatus {
  id: string;
  enabled: boolean;
  adapter: Adapter;
  bin: string;
  /** Resolved absolute executable path, `null` when not found on PATH. */
  path: string | null;
  available: boolean;
  readonly_args: string[];
  /** Selected model; `''` follows the CLI's own default. */
  model: string;
  /** Hand-written model ids from config.toml. */
  models: string[];
  /** User overrides + dynamically detected models (merged, dedup by id). */
  model_options: ModelOption[];
}

/* ------------------------------------------------------------------ */
/* Sessions, todos, reminders                                          */
/* ------------------------------------------------------------------ */

export type Role = 'user' | 'assistant' | 'system';

export interface ChatMessage {
  id: number;
  session_id: string;
  role: Role;
  content: string;
  attachments: string[];
  status: 'streaming' | 'done' | 'error' | 'aborted';
  created_at: number;
}

export interface SessionInfo {
  id: string;
  provider: string;
  external_sid: string | null;
  cwd: string;
  title: string;
  created_at: number;
  updated_at: number;
  messages: ChatMessage[];
}

export interface Todo {
  id: number;
  content: string;
  context_path: string | null;
  done: boolean;
  priority: number;
  created_at: number;
  completed_at: number | null;
}

export type ReminderStatus = 'pending' | 'fired' | 'dismissed';

export interface Reminder {
  id: number;
  message: string;
  /** Unix milliseconds. */
  trigger_at: number;
  cron_expr: string | null;
  status: ReminderStatus;
  created_at: number;
}

export interface QuickAction {
  key: string;
  label: string;
  prompt: string;
}

/* ------------------------------------------------------------------ */
/* Diagnostics, updates, MCP                                           */
/* ------------------------------------------------------------------ */

export type DoctorStatus = 'ok' | 'warn' | 'err' | 'info';

export interface DoctorLine {
  label: string;
  value: string;
  status: DoctorStatus;
}

export interface DoctorSection {
  title: string;
  lines: DoctorLine[];
}

export interface DoctorReport {
  generated_at: number;
  version: string;
  sections: DoctorSection[];
}

export type UpdateState =
  | 'not_configured'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error';

export interface UpdateStatus {
  state: UpdateState;
  current_version: string;
  latest_version: string | null;
  notes: string | null;
  /** 0..1 while downloading. */
  progress: number | null;
  message: string | null;
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  url: string | null;
  token_path: string;
  tools: string[];
}

export interface ProviderConfigItem {
  id: string;
  enabled: boolean;
  bin: string;
  adapter: string;
  model: string;
  models: string[];
  /** User overrides + dynamically detected models (merged, dedup by id). */
  model_options: ModelOption[];
}

/** Flat mirror of the Rust `AppConfigView` command return. */
export interface AppConfigView {
  path: string;
  schema_version: number;
  active_pet: string;
  eye_tracking: boolean;
  sleep: boolean;
  agents_default: string;
  permission_mode: string;
  quick_actions: QuickAction[];
  hotkey: string;
  github_proxy: string;
  mcp_enabled: boolean;
  mcp_port: number;
  providers: ProviderConfigItem[];
}

export interface ProviderPatch {
  id: string;
  enabled: boolean;
  bin: string;
  model: string;
}

export interface SettingsUpdate {
  active_pet?: string;
  eye_tracking?: boolean;
  sleep?: boolean;
  hotkey?: string;
  agents_default?: string;
  github_proxy?: string;
  mcp_enabled?: boolean;
  mcp_port?: number;
  providers?: ProviderPatch[];
}

export interface CursorSample {
  /** Global cursor position, logical px, desktop-relative (top-left origin). */
  gx: number;
  gy: number;
  /** Cursor position relative to the pet window, logical px. */
  lx: number;
  ly: number;
  w: number;
  h: number;
}
