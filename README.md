<p align="center">
  <strong>English</strong> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <a href="./README.ko.md">한국어</a>
</p>

# ClawDock 🐾

**A lightweight resident desktop AI Agent dock & companion** (macOS + Windows).

A Siamese cat or Guangxi tugou sitting quietly in the corner of your screen, backed by a read-only local Agent CLI gateway: drop a file or log onto the pet → a minimalist dark HUD pops up → **Claude Code / Codex / Antigravity / WorkBuddy** analyzes your code in **read-only mode** with streaming output. Includes `/t` todos, `/r` scheduled reminders, dynamic per-CLI model discovery, and a Local MCP Server.

🌐 **Website & Live Interactive Demo**: https://aimerandme.github.io/clawdock/

```text
Installer < 8MB · Idle RSS < 55MB · Idle CPU < 0.3% · Zero Keyboard-Hook Permissions
```

---

## Highlights

- **Drag & Feed Read-Only Analysis**: Drop code files, error logs, or folders onto the pet. Automatically derives the nearest Git root as `cwd`, intercepts sensitive files (`.env*`, `*.pem`, `id_rsa*`) until explicitly unlocked, and passes large/binary files (>5MB) by reference + head summary.
- **Multi-CLI Gateway & Dynamic Model Discovery**: Built-in adapters for `cc` (Claude Code), `codex`, `antigravity` (`agy` / ACP), `workbuddy` (ACP), plus `custom` templates. Automatically discovers each CLI's real available models from your local environment (`~/.claude/settings.json`, `~/.codex/models_cache.json`, `agy models`, ACP handshake) with local caching and one-click refresh.
- **Zero-Zombie Process Hosting**: Login-shell `PATH` recovery on macOS; Unix process-group (`-pgid`) and Windows `JobObject` (`KILL_ON_JOB_CLOSE`) teardown + `Stdio::null()` + 30s TTFT watchdog.
- **Pixel-Perfect Click-Through**: Rust-side `64×64` 1-bit Alpha Bitmask hit-testing with a `+24px` drag wakeup aura so OS `FileDrop` lands reliably without blocking your IDE.
- **Minimalist HUD & Built-in Settings**: Draggable frameless dark HUD (`Alt+Space`), `/t` checklist, `/r` min-heap reminders (`25m`, `17:30`, `daily 09:00`), `/doctor` diagnostics, and a `/settings` panel that patches `~/.pet-agent/config.toml` without touching your comments.
- **Extensible Pets & Local MCP**: Zero-asset `SvgRig2DRenderer` (Siamese Cat & Guangxi Dog with 2.5D eye tracking), drag-and-drop `.petpack` hot-loading, reserved `rive-2d` / lazy `three-3d` renderer slots, and a `127.0.0.1` Local MCP Server.

---

## Architecture

```mermaid
flowchart TB
    subgraph Stage["Window 1 · Pet Stage (Transparent Click-Through)"]
        R["IPetRenderer"]
        R2["SvgRig2DRenderer (Built-in)<br/>Spring-Damper Rig · 2.5D Gaze"]
        R3["rive-2d / three-3d<br/>(.petpack Lazy Slots)"]
        R --> R2
        R -.-> R3
    end

    subgraph Panel["Window 2 · Command HUD (Alt+Space)"]
        UI["Streaming Chat · File Capsules · Agent & Model Switch"]
        TK["/t Todos · /r Reminders · /doctor · /settings · /update"]
    end

    subgraph Core["Rust Core (Tauri v2)"]
        SENS["InputSensorBus<br/>Permissionless CursorTracker + 64×64 Alpha Bitmask"]
        GW["AgentDriver Gateway + PermissionPolicy(ReadOnly)<br/>cc · codex · antigravity(acp) · workbuddy · custom"]
        MOD["Dynamic Model Discovery<br/>Local CLI Probing + models-cache.json"]
        PROC["Process Tree Host<br/>pgid / JobObject · 0 Zombies · 30s TTFT Watchdog"]
        DB[("SQLite WAL<br/>sessions · messages · todos · reminders")]
        UPD["Updater<br/>GitHub Releases + Mirror Fallback + Minisign"]
        MCP["Local MCP Server<br/>127.0.0.1 + 0600 Token"]
    end

    Stage <-->|"ipc::Channel"| Core
    Panel <-->|"ipc::Channel"| Core
    SENS --> R
    GW --> PROC
    GW --> MOD
```

Full engineering specification: [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md) (v3.0).

---

## Quick Start (Development)

```bash
# Prerequisites: Node >= 20, Rust stable (macOS Xcode CLT or Windows MSVC)
npm install
npm run tauri dev     # Dual-window dev mode with Vite HMR
```

Verification gates:

```bash
npm run build                                            # Strict TypeScript + Vite build
cargo test --manifest-path src-tauri/Cargo.toml --lib    # Rust unit test suite
cargo check --manifest-path src-tauri/Cargo.toml --all-targets
```

---

## Usage & Shortcuts

| Action / Command | Description |
| :--- | :--- |
| **Drop files onto pet** | Feed files/folders to HUD; auto-detects Git root `cwd` and guards `.env*`/`*.pem`/`id_rsa*` |
| `Alt+Space` | Toggle HUD (floats over macOS fullscreen apps without switching Spaces); `Esc` to hide/abort |
| `Ctrl+Tab` | Cycle active Agent CLI (`cc` / `codex` / `antigravity` / `workbuddy`) |
| `1` `2` `3` | Quick actions after feeding files: Explain / Debug / Code Review |
| `/model [name\|default\|refresh]` | Inspect, switch, reset, or dynamically re-probe available models for the current CLI |
| `/t [text]` | Add a todo or open the keyboard-driven checklist (`↑↓` select · `Space` toggle · `D` delete) |
| `/r <time> <text>` | Schedule reminder (`25m`, `2h15m`, `17:30`, `daily 09:00`); `Enter` dismiss / `S` snooze 10m |
| `/settings` (`/config`) | Open graphical Settings panel (pet switch, eye tracking, sleep, CLI paths/models, proxy, MCP) |
| `/doctor` | 1-second environment diagnostics (PATH, detected CLIs, SQLite WAL, updater, MCP) |
| `/update` | Check & install signed GitHub Releases updates |
| `/pet [id]` | List or switch pet skins (e.g. `/pet siamese-cat`, `/pet guangxi-dog`) |
| **Pet interactions** | Double-click to boop · Hold & drag to move · Drag HUD top bar to reposition |

---

## Skin Packs (`.petpack`)

Drop a skin folder or a `.petpack` zip archive directly onto the pet to install and hot-load into `~/.pet-agent/pets/<pet-id>/`:

```jsonc
{
  "format": "petpack@1",
  "id": "orange-cat",
  "name": "Orange Tabby",
  "engine": "svg-rig-2d",          // or rive-2d / sprite-2d / three-3d (slots)
  "rig": "siamese-cat",            // base rig: siamese-cat | guangxi-dog
  "params": { "coat": "#FFA53D", "chub": 1.2, "mask": "radial" }
}
```

All `RigParams` defaults live in [`src/windows/pet/renderer/rig-defaults.ts`](./src/windows/pet/renderer/rig-defaults.ts). See [`assets/pets/`](./assets/pets/) for built-in examples.

---

## Custom CLI Adapter

Add any CLI in `~/.pet-agent/config.toml` (comments are preserved on settings updates):

```toml
[agents.providers.custom]
enabled = true
bin = "opencode"
adapter = "custom"
model = ""
args_template = ["-p", "{{prompt}}", "--model", "{{model}}", "--ctx", "{{files}}", "--cwd", "{{cwd}}"]
```

Placeholders: `{{prompt}}` · `{{model}}` · `{{files}}` · `{{cwd}}`.

---

## Local MCP Server

Listens strictly on `127.0.0.1:7717` with `Origin` validation and a `0600` Bearer token at `~/.pet-agent/mcp.token`, allowing external IDE agents to notify your pet:

| Tool | Purpose |
| :--- | :--- |
| `pet_notify` | Drive pet state & HUD toast (`idle` / `thinking` / `done` / `error` / `remind`) |
| `pet_todo_add` / `pet_todo_list` | Create or list todos |
| `pet_reminder_add` | Schedule reminders (`25m` / `17:30` / `daily 09:00`) |

CLI helper: `pet-agent mcp-notify "Build failed on service #3"`.

---

## Release & Auto-Update

1. Generate a Minisign keypair once (`npx @tauri-apps/cli signer generate -w ~/.tauri/pet-agent.key`), put the public key in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`), and store the private key/password in GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
2. Push a version tag (`git tag v0.1.0 && git push --tags`) → `.github/workflows/release.yml` builds macOS Universal (ad-hoc signed) + Windows x64 and publishes `latest.json` for in-app updates.
3. Users behind slow GitHub networks can set `github_proxy = "https://ghfast.top/"` in `config.toml` or `/settings`.

## License

[MIT](./LICENSE)
