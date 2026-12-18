/**
 * Settings panel (`/settings` or top-bar tab).
 * Edits live runtime flags immediately and patches `~/.pet-agent/config.toml`
 * in-place without destroying user comments.
 */
import { useEffect, useState } from 'preact/hooks';
import type {
  AppConfigView,
  PetInfo,
  ProviderConfigItem,
  ProviderStatus,
  SettingsUpdate,
} from '../../shared/types';
import { IconAlert, IconCheck, IconRefresh, IconX } from './icons';

function Toggle({
  checked,
  label,
  onChange,
  mini,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
  mini?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      class={`toggle ${mini ? 'toggle-mini' : ''} ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span class="toggle-knob" />
    </button>
  );
}

export function SettingsView({
  config,
  pets,
  providers,
  petScale,
  onSetPetScale,
  onSave,
  onOpenConfig,
  onRefreshProviders,
}: {
  config: AppConfigView;
  pets: PetInfo[];
  providers: ProviderStatus[];
  /** Current pet size tier (0.8 / 1.0 / 1.25). */
  petScale: number;
  onSetPetScale: (scale: number) => void;
  onSave: (patch: SettingsUpdate) => Promise<void>;
  onOpenConfig: () => void;
  onRefreshProviders: () => void | Promise<void>;
}) {
  const [activePet, setActivePet] = useState(config.active_pet);
  const [eyeTracking, setEyeTracking] = useState(config.eye_tracking);
  const [sleep, setSleep] = useState(config.sleep);
  const [hotkey, setHotkey] = useState(config.hotkey);
  const [defaultAgent, setDefaultAgent] = useState(config.agents_default);
  const [githubProxy, setGithubProxy] = useState(config.github_proxy);
  const [mcpEnabled, setMcpEnabled] = useState(config.mcp_enabled);
  const [mcpPort, setMcpPort] = useState(String(config.mcp_port));
  const [providerRows, setProviderRows] = useState<ProviderConfigItem[]>(config.providers);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActivePet(config.active_pet);
    setEyeTracking(config.eye_tracking);
    setSleep(config.sleep);
    setHotkey(config.hotkey);
    setDefaultAgent(config.agents_default);
    setGithubProxy(config.github_proxy);
    setMcpEnabled(config.mcp_enabled);
    setMcpPort(String(config.mcp_port));
    setProviderRows(config.providers);
  }, [config]);

  const statusMap = new Map(providers.map((p) => [p.id, p]));

  const commit = async (patch: SettingsUpdate) => {
    setError(null);
    setSaving(true);
    try {
      await onSave(patch);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAll = () => {
    const portNum = Number.parseInt(mcpPort, 10);
    if (!Number.isFinite(portNum) || portNum < 1024 || portNum > 65535) {
      setError('MCP 端口需在 1024 到 65535 之间');
      return;
    }
    void commit({
      active_pet: activePet,
      eye_tracking: eyeTracking,
      sleep,
      hotkey: hotkey.trim() || 'Alt+Space',
      agents_default: defaultAgent,
      github_proxy: githubProxy.trim(),
      mcp_enabled: mcpEnabled,
      mcp_port: portNum,
      providers: providerRows.map((p) => ({
        id: p.id,
        enabled: p.enabled,
        bin: p.bin,
        model: p.model.trim(),
      })),
    });
  };

  return (
    <div class="set-scroll">
      {error && (
        <div class="set-error" role="alert">
          <IconAlert size={13} />
          {error}
        </div>
      )}

      {/* 1. Appearance & interaction */}
      <section class="set-group">
        <div class="set-group-head">
          <span class="set-group-title">外观与交互</span>
          <span class="set-note">改动立即生效</span>
        </div>

        <div class="set-sub">桌宠角色</div>
        <div class="pet-grid">
          {pets
            .filter((p) => p.manifest && !p.error)
            .map((p) => {
              const id = p.manifest.id;
              const active = activePet === id;
              const coat = p.manifest.params?.coat;
              const point = p.manifest.params?.point;
              return (
                <button
                  key={id}
                  class={`pet-card ${active ? 'is-active' : ''}`}
                  title={p.manifest.description ?? id}
                  onClick={() => {
                    setActivePet(id);
                    void commit({ active_pet: id });
                  }}
                >
                  <span
                    class="pet-swatch"
                    style={
                      coat && point
                        ? `background: linear-gradient(135deg, ${coat} 50%, ${point} 50%)`
                        : undefined
                    }
                  />
                  {p.manifest.name}
                  {p.origin === 'user' && <span class="pet-tag">自定义</span>}
                </button>
              );
            })}
        </div>

        <div class="set-field">
          <span class="set-field-label">桌宠尺寸</span>
          <div class="seg">
            {(
              [
                [0.8, '小'],
                [1, '中'],
                [1.25, '大'],
              ] as const
            ).map(([scale, label]) => (
              <button
                key={label}
                class={`seg-btn ${petScale === scale ? 'is-active' : ''}`}
                title={`按 ${scale}x 缩放桌宠窗口`}
                onClick={() => onSetPetScale(scale)}
              >
                {label}
              </button>
            ))}
          </div>
          <span class="set-note">立即生效并记忆</span>
        </div>

        <div class="set-row-stack">
          <div class="set-row">
            <span class="set-row-label">
              鼠标眼神跟随
              <span class="set-row-desc">宠物注视方向跟随光标</span>
            </span>
            <Toggle
              checked={eyeTracking}
              label="鼠标眼神跟随"
              onChange={(next) => {
                setEyeTracking(next);
                void commit({ eye_tracking: next });
              }}
            />
          </div>
          <div class="set-row">
            <span class="set-row-label">
              免打扰模式
              <span class="set-row-desc">宠物入睡，暂停提醒动效</span>
            </span>
            <Toggle
              checked={sleep}
              label="免打扰模式"
              onChange={(next) => {
                setSleep(next);
                void commit({ sleep: next });
              }}
            />
          </div>
          <div class="set-field">
            <span class="set-field-label">唤出快捷键</span>
            <input
              class="text-input"
              value={hotkey}
              placeholder="Alt+Space"
              aria-label="唤出快捷键"
              onInput={(e) => setHotkey((e.target as HTMLInputElement).value)}
            />
            <span class="set-note">重启生效</span>
          </div>
        </div>
      </section>

      {/* 2. Agent CLIs */}
      <section class="set-group">
        <div class="set-group-head">
          <span class="set-group-title">Agent CLI</span>
          <button
            class={`link-btn ${probing ? 'is-loading' : ''}`}
            disabled={probing}
            title="重新检测 CLI 并刷新各 Agent 的本机模型列表"
            onClick={() => {
              if (probing) return;
              setProbing(true);
              void Promise.resolve(onRefreshProviders())
                .catch((err) => setError(String(err)))
                .finally(() => setProbing(false));
            }}
          >
            <IconRefresh size={11} />
            {probing ? '探测中…' : '重新检测'}
          </button>
        </div>

        <div class="set-field">
          <span class="set-field-label">默认 Agent</span>
          <div class="seg">
            {providerRows.map((p) => (
              <button
                key={p.id}
                class={`seg-btn ${defaultAgent === p.id ? 'is-active' : ''}`}
                onClick={() => setDefaultAgent(p.id)}
              >
                {p.id}
              </button>
            ))}
          </div>
        </div>

        <div class="cli-list">
          {providerRows.map((p, idx) => {
            const st = statusMap.get(p.id);
            const ok = st?.available ?? false;
            return (
              <div key={p.id} class="cli-row">
                <Toggle
                  mini
                  checked={p.enabled}
                  label={`启用 ${p.id}`}
                  onChange={(checked) => {
                    setProviderRows((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, enabled: checked } : r)),
                    );
                  }}
                />
                <span class="cli-id">{p.id}</span>
                <span
                  class={`cli-status ${ok ? 'is-ok' : 'is-missing'}`}
                  title={ok ? st?.path ?? '已检测到' : '未在 PATH 中找到'}
                >
                  {ok ? <IconCheck size={12} /> : <IconX size={12} />}
                </span>
                <input
                  class="text-input cli-bin-input"
                  value={p.bin}
                  placeholder="命令或绝对路径"
                  aria-label={`${p.id} 可执行文件`}
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    setProviderRows((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, bin: val } : r)),
                    );
                  }}
                />
                <input
                  class="text-input cli-model-input"
                  list={`model-presets-${p.id}`}
                  value={p.model}
                  placeholder="默认模型"
                  aria-label={`${p.id} 模型`}
                  title="留空跟随 CLI 自身配置的默认模型"
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    setProviderRows((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, model: val } : r)),
                    );
                  }}
                />
                <datalist id={`model-presets-${p.id}`}>
                  {p.model_options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label !== o.id ? o.label : null}
                    </option>
                  ))}
                </datalist>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Updater & Local MCP */}
      <section class="set-group">
        <div class="set-group-head">
          <span class="set-group-title">更新与 Local MCP</span>
        </div>

        <div class="set-field">
          <span class="set-field-label">GitHub 代理</span>
          <input
            class="text-input"
            value={githubProxy}
            placeholder="可选，如 https://ghfast.top/"
            aria-label="GitHub 代理地址"
            onInput={(e) => setGithubProxy((e.target as HTMLInputElement).value)}
          />
        </div>

        <div class="set-row-stack">
          <div class="set-row">
            <span class="set-row-label">
              Local MCP
              <span class="set-row-desc">127.0.0.1 本地服务，Token 鉴权</span>
            </span>
            <Toggle
              checked={mcpEnabled}
              label="启用 Local MCP"
              onChange={(next) => setMcpEnabled(next)}
            />
          </div>
          <div class="set-field">
            <span class="set-field-label">MCP 端口</span>
            <input
              class="text-input text-input-port"
              value={mcpPort}
              placeholder="7717"
              aria-label="MCP 端口"
              onInput={(e) => setMcpPort((e.target as HTMLInputElement).value)}
            />
            <span class="set-note">重启生效</span>
          </div>
        </div>
      </section>

      {/* Footer actions */}
      <div class="set-footer">
        <button class="btn-ghost" onClick={onOpenConfig} title={config.path}>
          打开 config.toml
        </button>
        <button class="btn-primary" disabled={saving} onClick={handleSaveAll}>
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </div>
  );
}
