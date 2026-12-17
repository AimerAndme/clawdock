/**
 * Minimalist dark-mono Settings panel (`/settings` or top-bar tab).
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

export function SettingsView({
  config,
  pets,
  providers,
  onSave,
  onOpenConfig,
  onRefreshProviders,
}: {
  config: AppConfigView;
  pets: PetInfo[];
  providers: ProviderStatus[];
  onSave: (patch: SettingsUpdate) => Promise<void>;
  onOpenConfig: () => void;
  onRefreshProviders: () => void;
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
      setError('MCP 端口需在 1024 ~ 65535 之间');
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
      providers: providerRows.map((p) => ({ id: p.id, enabled: p.enabled, bin: p.bin })),
    });
  };

  return (
    <div class="flex-1 space-y-3 overflow-y-auto px-3 py-2.5 text-[12px]">
      {error && (
        <div class="rounded border border-[#522424] bg-[#211214] px-2.5 py-1.5 text-[11px] text-[#f08080]">
          ⚠ {error}
        </div>
      )}

      {/* 1. General & Pet */}
      <section class="space-y-2 rounded-md border border-[#1a212b] bg-[#0d1117]/80 p-2.5">
        <div class="flex items-center justify-between text-[10.5px] uppercase tracking-wider text-[#6e7b8b]">
          <span>外观与交互</span>
          <span class="text-[#4a5560]">立即生效</span>
        </div>

        <div class="space-y-1">
          <div class="text-[11px] text-[#9aa7b6]">桌宠角色</div>
          <div class="flex flex-wrap gap-1.5">
            {pets
              .filter((p) => p.manifest && !p.error)
              .map((p) => {
                const id = p.manifest.id;
                const active = activePet === id;
                return (
                  <button
                    key={id}
                    class={`rounded border px-2 py-1 text-[11px] transition-colors ${
                      active
                        ? 'border-[#2c4a3a] bg-[#13261d] text-[#7ee0a3]'
                        : 'border-[#232b36] bg-[#11161d] text-[#9aa7b6] hover:border-[#303c4a] hover:text-[#e6edf3]'
                    }`}
                    onClick={() => {
                      setActivePet(id);
                      void commit({ active_pet: id });
                    }}
                  >
                    {p.manifest.name}
                    {p.origin === 'user' ? ' ·自定义' : ''}
                  </button>
                );
              })}
          </div>
        </div>

        <div class="grid grid-cols-2 gap-2 pt-0.5">
          <label class="flex cursor-pointer items-center justify-between rounded border border-[#1f2732] bg-[#0b0f14] px-2.5 py-1.5">
            <span class="text-[11.5px] text-[#c9d3df]">鼠标眼神跟随</span>
            <input
              type="checkbox"
              checked={eyeTracking}
              class="accent-[#7ee0a3]"
              onChange={(e) => {
                const next = (e.target as HTMLInputElement).checked;
                setEyeTracking(next);
                void commit({ eye_tracking: next });
              }}
            />
          </label>
          <label class="flex cursor-pointer items-center justify-between rounded border border-[#1f2732] bg-[#0b0f14] px-2.5 py-1.5">
            <span class="text-[11.5px] text-[#c9d3df]">免打扰 Sleep</span>
            <input
              type="checkbox"
              checked={sleep}
              class="accent-[#7ee0a3]"
              onChange={(e) => {
                const next = (e.target as HTMLInputElement).checked;
                setSleep(next);
                void commit({ sleep: next });
              }}
            />
          </label>
        </div>

        <div class="flex items-center gap-2 pt-0.5">
          <span class="w-20 shrink-0 text-[11px] text-[#9aa7b6]">唤出快捷键</span>
          <input
            class="flex-1 rounded border border-[#232b36] bg-[#0b0f14] px-2 py-1 font-mono text-[11.5px] text-[#e6edf3] focus:border-[#2c4a3a]"
            value={hotkey}
            placeholder="Alt+Space"
            onInput={(e) => setHotkey((e.target as HTMLInputElement).value)}
          />
          <span class="text-[10px] text-[#4a5560]">重启生效</span>
        </div>
      </section>

      {/* 2. Agent CLIs */}
      <section class="space-y-2 rounded-md border border-[#1a212b] bg-[#0d1117]/80 p-2.5">
        <div class="flex items-center justify-between text-[10.5px] uppercase tracking-wider text-[#6e7b8b]">
          <span>Agent CLI（只读模式）</span>
          <button
            class="text-[10.5px] normal-case text-[#7fb5ff] hover:underline"
            onClick={onRefreshProviders}
          >
            重新检测
          </button>
        </div>

        <div class="flex items-center gap-2">
          <span class="w-20 shrink-0 text-[11px] text-[#9aa7b6]">默认 Agent</span>
          <div class="flex flex-wrap gap-1">
            {providerRows.map((p) => (
              <button
                key={p.id}
                class={`rounded border px-2 py-0.5 font-mono text-[11px] ${
                  defaultAgent === p.id
                    ? 'border-[#2c4a3a] bg-[#13261d] text-[#7ee0a3]'
                    : 'border-[#232b36] bg-[#0b0f14] text-[#8a97a6] hover:text-[#e6edf3]'
                }`}
                onClick={() => setDefaultAgent(p.id)}
              >
                {p.id}
              </button>
            ))}
          </div>
        </div>

        <div class="space-y-1.5 pt-0.5">
          {providerRows.map((p, idx) => {
            const st = statusMap.get(p.id);
            const ok = st?.available ?? false;
            return (
              <div
                key={p.id}
                class="flex items-center gap-2 rounded border border-[#1a212b] bg-[#0b0f14] px-2 py-1"
              >
                <input
                  type="checkbox"
                  checked={p.enabled}
                  class="accent-[#7ee0a3]"
                  title="启用/禁用"
                  onChange={(e) => {
                    const checked = (e.target as HTMLInputElement).checked;
                    setProviderRows((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, enabled: checked } : r)),
                    );
                  }}
                />
                <span
                  class={`h-1.5 w-1.5 shrink-0 rounded-full ${ok ? 'bg-[#7ee0a3]' : 'bg-[#4a5560]'}`}
                  title={ok ? st?.path ?? '已检测到' : '未在 PATH 中找到'}
                />
                <span class="w-20 shrink-0 font-mono text-[11px] text-[#c9d3df]">{p.id}</span>
                <input
                  class="min-w-0 flex-1 rounded border border-[#232b36] bg-[#0d1117] px-1.5 py-0.5 font-mono text-[11px] text-[#e6edf3] focus:border-[#2c4a3a]"
                  value={p.bin}
                  placeholder="命令或绝对路径"
                  onInput={(e) => {
                    const val = (e.target as HTMLInputElement).value;
                    setProviderRows((rows) =>
                      rows.map((r, i) => (i === idx ? { ...r, bin: val } : r)),
                    );
                  }}
                />
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Updater & Local MCP */}
      <section class="space-y-2 rounded-md border border-[#1a212b] bg-[#0d1117]/80 p-2.5">
        <div class="text-[10.5px] uppercase tracking-wider text-[#6e7b8b]">更新源与 Local MCP</div>

        <div class="flex items-center gap-2">
          <span class="w-20 shrink-0 text-[11px] text-[#9aa7b6]">GitHub 代理</span>
          <input
            class="flex-1 rounded border border-[#232b36] bg-[#0b0f14] px-2 py-1 font-mono text-[11px] text-[#e6edf3] placeholder-[#4a5560] focus:border-[#2c4a3a]"
            value={githubProxy}
            placeholder="可选，如 https://ghfast.top/"
            onInput={(e) => setGithubProxy((e.target as HTMLInputElement).value)}
          />
        </div>

        <div class="flex items-center gap-2">
          <label class="flex cursor-pointer items-center gap-2 text-[11px] text-[#9aa7b6]">
            <input
              type="checkbox"
              checked={mcpEnabled}
              class="accent-[#7ee0a3]"
              onChange={(e) => setMcpEnabled((e.target as HTMLInputElement).checked)}
            />
            <span>Local MCP (127.0.0.1)</span>
          </label>
          <input
            class="w-20 rounded border border-[#232b36] bg-[#0b0f14] px-2 py-0.5 font-mono text-[11px] text-[#e6edf3] focus:border-[#2c4a3a]"
            value={mcpPort}
            placeholder="7717"
            onInput={(e) => setMcpPort((e.target as HTMLInputElement).value)}
          />
          <span class="text-[10px] text-[#4a5560]">重启生效</span>
        </div>
      </section>

      {/* Footer actions */}
      <div class="flex items-center justify-between pt-0.5">
        <button
          class="rounded border border-[#232b36] bg-[#0d1117] px-2.5 py-1 text-[11px] text-[#9aa7b6] hover:border-[#303c4a] hover:text-[#e6edf3]"
          onClick={onOpenConfig}
          title={config.path}
        >
          打开 config.toml
        </button>
        <button
          disabled={saving}
          class="rounded border border-[#2c4a3a] bg-[#13261d] px-3 py-1 text-[11.5px] text-[#7ee0a3] hover:bg-[#193527] disabled:opacity-50"
          onClick={handleSaveAll}
        >
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </div>
  );
}
