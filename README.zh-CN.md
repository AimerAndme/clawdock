<p align="center">
  <a href="./README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="./README.ja.md">日本語</a> ·
  <a href="./README.ko.md">한국어</a>
</p>

# ClawDock 🐾

**常驻桌面的轻量级 AI Agent 交互入口与效率中枢**（macOS + Windows）。

一只趴在桌面角落的**暹罗猫 / 广西田园犬**，背后是只读托管的本地 Agent CLI 网关：拖文件给它 → 极简暗黑 HUD 弹出 → **Claude Code / Codex / Antigravity / WorkBuddy** 以**只读模式**分析代码并流式输出。内置 `/t` 待办、`/r` 定时提醒、按 CLI 动态探测真实模型列表、可视化设置页与 Local MCP 双向联动。

🌐 **官网与在线交互演示**：https://aimerandme.github.io/clawdock/

```text
安装包 < 8MB · 常驻内存 < 55MB · 空闲 CPU < 0.3% · 零键盘监听系统权限
```

---

## 核心特性

- **拖文件投喂 · 只读安全分析**：将报错日志、代码文件或目录直接拖到桌宠身上，自动向上推导 Git 根目录作为 `cwd`；敏感凭证（`.env*` / `*.pem` / `id_rsa*`）默认标红拦截需显式解锁；>5MB 大文件与二进制仅传路径引用与头部摘要。
- **四大 Agent CLI 与动态模型探测**：原生内置 `cc`（Claude Code）、`codex`、`antigravity`（`agy` / ACP）、`workbuddy`（ACP）及 `custom` 模板。拒绝写死过时模型列表，自动读取本机真实配置与接口（`~/.claude/settings.json`、`~/.codex/models_cache.json`、`agy models`、ACP 握手）动态探测可用模型并本地缓存。
- **零僵尸进程树托管**：macOS 启动通过 Login Shell 补齐 GUI `PATH`；Unix 独立进程组（`-pgid`）与 Windows `JobObject` 强杀整棵进程树；只读模式强制 `Stdio::null()` + 30s 首包超时熔断。
- **Rust 原生像素穿透**：`64×64` 1-bit Alpha 掩码在 Rust 内存微秒级查表切换穿透，附带 `+24px` 拖拽唤醒光环，既不遮挡底层 IDE 点击，又确保系统 `FileDrop` 100% 接住文件。
- **Hallmark 极简 HUD 与设置页**：无边框可拖动暗黑 HUD（`Alt+Space` 唤出，全屏 IDE 不跳空间），内含对话、`/t` 待办、`/r` 提醒、`/doctor` 诊断与 `/settings` 图形化设置页（无损写回 `~/.pet-agent/config.toml`，绝不破坏手写注释）。
- **开放宠物皮肤与 Local MCP**：内置零外部资产的 `SvgRig2DRenderer`（暹罗猫 & 广西田园犬 2.5D 眼神跟随），支持 `.petpack` 拖入热加载、预留 `rive-2d` / 懒加载 `three-3d` 渲染槽位，并在 `127.0.0.1` 提供带鉴权的 Local MCP Server。

---

## 架构

```mermaid
flowchart TB
    subgraph Stage["Window 1 · Pet Stage（常驻透明穿透窗）"]
        R["IPetRenderer"]
        R2["SvgRig2DRenderer（内置）<br/>弹簧阻尼骨骼 · 2.5D 眼神跟随"]
        R3["rive-2d / three-3d<br/>（.petpack 懒加载插槽）"]
        R --> R2
        R -.-> R3
    end

    subgraph Panel["Window 2 · Command HUD（Alt+Space 唤出）"]
        UI["流式问答 · 文件胶囊 · Agent 与模型切换"]
        TK["/t 待办 · /r 提醒 · /doctor · /settings · /update"]
    end

    subgraph Core["Rust Core（Tauri v2）"]
        SENS["InputSensorBus<br/>免权限 CursorTracker + 64×64 Bitmask 穿透引擎"]
        GW["AgentDriver 网关 + PermissionPolicy(ReadOnly)<br/>cc · codex · antigravity(acp) · workbuddy · custom"]
        MOD["动态模型探测<br/>按 CLI 分源探测 + models-cache.json 缓存"]
        PROC["进程树托管<br/>pgid / JobObject · 0 僵尸 · 30s TTFT 熔断"]
        DB[("SQLite WAL<br/>sessions · messages · todos · reminders")]
        UPD["Updater<br/>GitHub Releases + 多源 fallback + Minisign"]
        MCP["Local MCP Server<br/>127.0.0.1 + 0600 Token"]
    end

    Stage <-->|"ipc::Channel 流式"| Core
    Panel <-->|"ipc::Channel"| Core
    SENS --> R
    GW --> PROC
    GW --> MOD
```

完整施工级工程规范见 [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md)（v3.0）。

---

## 快速开始（开发）

```bash
# 依赖：Node ≥ 20，Rust stable（含 macOS Xcode CLT 或 Windows MSVC）
npm install
npm run tauri dev     # 双窗口开发模式（Vite 热更新）
```

验收门禁：

```bash
npm run build                                            # 前端严格 typecheck + 多页打包
cargo test --manifest-path src-tauri/Cargo.toml --lib    # 后端全量单元测试
cargo check --manifest-path src-tauri/Cargo.toml --all-targets
```

---

## 用法与快捷键

| 操作 / 指令 | 说明 |
| :--- | :--- |
| **拖文件到桌宠** | 投喂文件/目录至 HUD，自动推导 Git 根为 `cwd`，敏感凭证（`.env*`/`*.pem`/`id_rsa*`）默认标红拦截 |
| `Alt+Space` | 唤出 / 收起 HUD（macOS 全屏 IDE 上直接浮出不跳空间）；`Esc` 隐藏或中断流式输出 |
| `Ctrl+Tab` | 秒切 Agent（`cc` / `codex` / `antigravity` / `workbuddy`） |
| `1` `2` `3` | 投喂后快捷预设动作：解释代码 / 排查问题 / 代码审查 |
| `/model [名称\|default\|refresh]` | 查看、切换、恢复默认或重新动态探测当前 CLI 的真实可用模型 |
| `/t [内容]` | 快速新增待办，或直接回车展开键盘清单（`↑↓` 选择 · `Space` 勾选 · `D` 删除） |
| `/r <时间> <内容>` | 定时提醒，支持 `25m`、`2h15m`、`17:30`、`daily 09:00`；到点 `Enter` 知道了 / `S` 延后 10m |
| `/settings`（`/config`） | 打开极简设置页（切宠物、眼神跟随、免打扰、CLI 路径与模型、更新代理、MCP） |
| `/doctor` | 1 秒环境自检：PATH、四大 CLI 路径与版本、SQLite/WAL、更新源、MCP |
| `/update` | 检查并安装 GitHub Releases 签名更新 |
| `/pet [id]` | 查看或切换宠物皮肤（如 `/pet siamese-cat`、`/pet guangxi-dog`） |
| **交互彩蛋** | 双击桌宠摸头回弹 · 按住桌宠或 HUD 顶栏可自由拖动 · 托盘菜单可快速切宠/进设置 |

---

## 皮肤包（`.petpack`）

将皮肤文件夹或改后缀为 `.petpack` 的 zip 压缩包直接拖给桌宠，即自动校验并热加载至 `~/.pet-agent/pets/<pet-id>/`：

```jsonc
{
  "format": "petpack@1",
  "id": "orange-cat",
  "name": "橘猫",
  "engine": "svg-rig-2d",          // 或 rive-2d / sprite-2d / three-3d（扩展插槽）
  "rig": "siamese-cat",            // 基于：siamese-cat | guangxi-dog
  "params": { "coat": "#FFA53D", "chub": 1.2, "mask": "radial" }
}
```

全量参数默认值见 [`src/windows/pet/renderer/rig-defaults.ts`](./src/windows/pet/renderer/rig-defaults.ts)，参考样例见 [`assets/pets/`](./assets/pets/)。

---

## 自定义 CLI 扩展

在 `~/.pet-agent/config.toml` 中接入任意自定义 CLI（界面保存设置时会按节局部补丁，保留你的注释）：

```toml
[agents.providers.custom]
enabled = true
bin = "opencode"
adapter = "custom"
model = ""
args_template = ["-p", "{{prompt}}", "--model", "{{model}}", "--ctx", "{{files}}", "--cwd", "{{cwd}}"]
```

支持占位符：`{{prompt}}` · `{{model}}` · `{{files}}` · `{{cwd}}`。

---

## Local MCP 联动

桌宠仅在 `127.0.0.1:7717` 暴露本地 MCP 工具（校验 `Origin` 防 DNS Rebinding，Bearer Token 存于 `0600` 权限的 `~/.pet-agent/mcp.token`），外部 IDE Agent 可直接反向驱动桌宠：

| 工具 | 作用 |
| :--- | :--- |
| `pet_notify` | 驱动宠物状态 + HUD 气泡（`idle` / `thinking` / `done` / `error` / `remind`） |
| `pet_todo_add` / `pet_todo_list` | 新增 / 查询待办 |
| `pet_reminder_add` | 添加定时提醒（`25m` / `17:30` / `daily 09:00`） |

命令行快捷入口：`pet-agent mcp-notify "构建失败，看一眼 3 号服务"`。

---

## 发版与自动更新

1. 一次性生成签名密钥对：`npx @tauri-apps/cli signer generate -w ~/.tauri/pet-agent.key`，公钥填入 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`，私钥与密码存入 GitHub Secrets（`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）。
2. 推送版本标签（`git tag v0.1.0 && git push --tags`）→ `.github/workflows/release.yml` 自动构建 macOS Universal（Ad-hoc 签名）+ Windows x64 并生成 `latest.json`。
3. 国内网络可在设置页或 `config.toml` 中配置 `github_proxy = "https://ghfast.top/"` 加速更新下载。

## 开源协议

[MIT](./LICENSE)
