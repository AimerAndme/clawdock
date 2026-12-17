# pet-agent 🐾

**常驻桌面的轻量级 AI Agent 交互入口与效率中枢**（macOS + Windows）。

一只趴在桌面角落的暹罗猫 / 广西田园犬，背后是只读托管的本地 Agent CLI 网关：
拖文件给它 → 极简终端风 HUD 弹出 → Claude Code / Codex / Antigravity / WorkBuddy
以 **只读模式** 分析代码并流式输出。外加 `/t` 待办与 `/r` 定时提醒，到点猫拍屏幕、狗摇尾巴。

```
安装包 < 8MB · 常驻内存 < 55MB · 空闲 CPU < 0.3% · 零系统权限申请
```

---

## 架构

```mermaid
flowchart TB
    subgraph Stage["Window 1 · pet stage（常驻透明穿透窗）"]
        R["IPetRenderer"]
        R2["SvgRig2DRenderer (MVP)<br/>弹簧阻尼骨骼 · 2.5D 眼神跟随"]
        R3["rive-2d / three-3d<br/>（.petpack 懒加载插槽）"]
        R --> R2
        R -.-> R3
    end

    subgraph Panel["Window 2 · Command HUD（Alt+Space 唤出）"]
        UI["流式问答 · 文件胶囊 · Ctrl+Tab 秒切 Agent"]
        TK["/t 待办 · /r 提醒 · /doctor · /update"]
    end

    subgraph Core["Rust core（Tauri v2）"]
        SENS["InputSensorBus<br/>CursorTracker（免权限）+ 64×64 Bitmask 穿透引擎"]
        GW["AgentDriver 网关 + PermissionPolicy(ReadOnly)<br/>cc · codex · antigravity(acp) · workbuddy · custom"]
        PROC["进程树托管<br/>pgid/JobObject · 0 僵尸 · 30s TTFT 熔断"]
        DB[("SQLite WAL<br/>sessions · messages · todos · reminders")]
        UPD["updater<br/>GitHub Releases + 多源 fallback"]
        MCP["Local MCP Server<br/>127.0.0.1 + token"]
    end

    Stage <-->|"ipc::Channel 流式"| Core
    Panel <-->|"ipc::Channel"| Core
    SENS --> R
    GW --> PROC
```

核心设计约束全部落在 [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md)（v3.0 施工级规范）：
Rust 侧 `64×64` 1-bit Alpha Bitmask 原生穿透引擎（+24px 拖拽光环保证 FileDrop 100% 接住）、
登录 Shell PATH 嗅探、跨平台进程树强杀、HUD 四象限防越界定位、敏感文件护栏、
`config.toml` 全字段向后兼容、SQLite `user_version` 自动备份迁移。

## 快速开始（开发）

```bash
# 依赖：Node ≥ 20，Rust stable（含 macOS Xcode CLT）
npm install
npm run tauri dev     # 开发模式（双窗口热更新）
```

验收门禁（全部通过后才可发版）：

```bash
cargo test --lib      # 后端单元测试（bitmask / 护栏 / 提醒解析 / 迁移 / 配置兼容…）
npm run build         # 前端 typecheck + 多页打包，零错误
cargo check && cargo build
```

图标由纯代码生成（无二进制资产入库）：`npm run icons`。

## 用法

| 操作 | 说明 |
| :--- | :--- |
| **拖文件到桌宠** | 敏感凭证（`.env*` / `*.pem` / `id_rsa*`…）标红拦截，需显式解锁；>5MB / 二进制仅传路径+头部摘要；自动推导 Git 根为 cwd |
| `Alt+Space` | 唤出 / 收起 HUD（全屏 IDE 上直接浮出，不切空间）；`Esc` 隐藏 |
| `Ctrl+Tab` | 秒切 Agent（cc / codex / antigravity / workbuddy） |
| `1` `2` `3` | 投喂后快捷动作：解释代码 / 排查问题 / 代码审查 |
| `/t 东西` | 极简待办；`/t` 回车展开清单（`↑↓` 选择 · `Space` 勾选 · `D` 删除） |
| `/r 25m 提交日报` | 定时提醒，支持 `25m` `2h15m` `17:30` `daily 09:00`；到点 `Enter` 知道了 / `S` 延后10m |
| `/doctor` | 1 秒自检：PATH、四大 CLI 路径与版本、SQLite/WAL、更新源、MCP |
| `/update` | 检查并安装更新（GitHub Releases + 多源 fallback + Minisign 校验） |
| `/pet` `/pet siamese-cat` | 查看 / 切换宠物皮肤 |
| 双击桌宠 | 摸头（物理回弹彩蛋） · 按住可拖动 · 托盘菜单可切宠物 / 免打扰 / 退出 |

## 皮肤包（.petpack）

把皮肤文件夹或 zip 改后缀 `.petpack` 直接拖给桌宠即自动安装热加载：

```
~/.pet-agent/pets/<pet-id>/
└── manifest.json
```

```jsonc
{
  "format": "petpack@1",
  "id": "orange-cat",
  "name": "橘猫",
  "engine": "svg-rig-2d",          // 或 rive-2d / sprite-2d / three-3d（插槽）
  "rig": "siamese-cat",            // 基于：siamese-cat | guangxi-dog
  "params": { "coat": "#FFA53D", "chub": 1.2, "mask": "radial" }
}
```

所有参数字段均可省略（`RigParams` 全量默认值见
`src/windows/pet/renderer/rig-defaults.ts`）；zip 内禁止 `../` 路径与超大文件，
校验失败自动拒绝。参考样例：[`assets/pets/`](./assets/pets/)。

## 自定义 CLI 扩展

`~/.pet-agent/config.toml` 中任意 CLI 一行接入（该文件**永不被程序覆写**，注释安全）：

```toml
[agents.providers.custom]
enabled = true
bin = "opencode"
adapter = "custom"
args_template = ["-p", "{{prompt}}", "--ctx", "{{files}}", "--cwd", "{{cwd}}"]
```

占位符：`{{prompt}}`（问题）· `{{files}}`（投喂路径列表）· `{{cwd}}`（推导的工作目录）。

## Local MCP 联动

桌宠在 `127.0.0.1:7717` 暴露 MCP 工具（Bearer token 位于 `~/.pet-agent/mcp.token`，权限 0600，
校验 Origin 防 DNS rebinding），外部 IDE Agent 可直接驱动桌宠：

| 工具 | 作用 |
| :--- | :--- |
| `pet_notify` | 驱动宠物状态 + HUD 气泡（`idle/thinking/done/error/remind`） |
| `pet_todo_add` / `pet_todo_list` | 增 / 查待办 |
| `pet_reminder_add` | 加定时提醒（`25m` / `17:30` / `daily 09:00`） |

命令行入口：`pet-agent mcp-notify "构建失败，看一眼 3 号服务"`。

## 发版

1. `npx @tauri-apps/cli signer generate -w ~/.tauri/pet-agent.key`（一次性），公钥填入
   `tauri.conf.json` 的 `plugins.updater.pubkey`，私钥存 GitHub Secrets
   （`TAURI_SIGNING_PRIVATE_KEY` / `..._PASSWORD`）。
2. `git tag v0.x.0 && git push --tags` → `.github/workflows/release.yml` 自动构建
   macOS Universal（Ad-hoc 签名）+ Windows x64，发布产物与 `latest.json`。
3. 国内网络可在 `config.toml` 配置 `github_proxy = "https://ghfast.top/"` 加速更新下载。

## License

MIT
