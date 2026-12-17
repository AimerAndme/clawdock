# AGENTS.md — 开源 Agent 桌宠项目执行指南

本仓库是常驻桌面的轻量级 AI Agent 交互入口与效率中枢（macOS + Windows）。所有架构决策、技术栈、数据库 DDL、IPC 协议与底层避坑约束均已定稿于同目录的 [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md)（v3.0 施工级工程规范）。

## 编码铁律（严禁违背）

1. **技术栈锁定**：
   - 原生层：`Tauri v2 (Rust)`（仅适配 macOS + Windows，开启 LTO / Strip 体积优化）。
   - 前端层：`Vite + TypeScript + Preact + Tailwind CSS`（多入口双窗口：`pet.html` 透明宠物舞台窗 + `hud.html` 极简暗黑终端风交互面板窗）。
   - 存储与配置：`SQLite (WAL 模式)` + `~/.pet-agent/config.toml`（所有配置结构体字段必须加 `#[serde(default)]` 保向后兼容）。
2. **四大可扩展抽象层不可写死**：
   - `IPetRenderer`：首版实现零外部资产依赖的 `SvgRig2DRenderer`（参数化矢量分层 + 弹簧阻尼物理骨骼，内置 `siamese-cat` 暹罗猫与 `guangxi-dog` 广西田园犬），保留 `rive-2d` 与动态懒加载 `three-3d` 接口。
   - `AgentDriver` + `PermissionPolicy`：内置 `cc` (Claude Code)、`codex`、`antigravity` (`agy`)、`workbuddy` 四大适配器及 `custom` 自定义 CLI 模板；MVP 锁定 `Policy::ReadOnly`，保留 `AskOnMutate` 审批插槽。
   - `InputSensorBus`：首版仅启用免系统敏感权限的 `CursorTracker`（全局鼠标坐标采样驱动眼神跟随）+ `AgentStateSensor`，预留 `feature = "input-hook"` 键鼠敲击扩展槽。
3. **系统级排雷硬约束（详见 `TECHNICAL_DESIGN.md` 第六节）**：
   - **像素穿透**：禁止仅用前端 DOM `mousemove` 判穿透；必须使用 `64x64` 1-bit Alpha Bitmask 同步至 Rust，由 Rust 侧查表切换 `set_ignore_cursor_events`，并实现拖拽 `+24px` 唤醒光环确保系统 `FileDrop` 可靠命中。
   - **子进程管控**：macOS 启动必须通过 Login Shell (`$SHELL -ilc "env"`) 补齐 GUI `PATH`；Windows 必须使用 `CREATE_NO_WINDOW` + `JobObject (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)`，macOS 必须使用独立进程组 `process_group(0)` + `-pgid` 清理整棵进程树，确保中断后 **0 僵尸进程残留**；只读模式设 `Stdio::null()` + 30s 首包超时熔断。
   - **多屏与全屏**：macOS 采用 `NSPanel (NonActivatingPanel)` + `CanJoinAllSpaces | FullScreenAuxiliary`；HUD 弹窗必须实现基于当前显示器 `work_area` 与 `scale_factor` 的四象限防越界翻转定位。
   - **流式通信**：高频 Token 流强制使用 `tauri::ipc::Channel<AgentStreamEvent>`，禁用全局 `app.emit`。

## 分阶段实施清单

- **Sprint 1**：初始化 Git 与 Tauri v2 + Preact 双窗口工程；打通 Mac/Win 透明置顶、Rust `64x64` Alpha Bitmask 穿透与拖拽唤醒、四象限 HUD 唤出（`Alt+Space`）；落地 `SvgRig2DRenderer` 暹罗猫 & 广西田园犬 2.5D 眼神跟随与状态切换；确保 `cargo check` 与前端构建零报错。
- **Sprint 2**：落地 `config.toml`、Login Shell `PATH` 嗅探、进程树安全托管；打通 `cc` / `codex` / `antigravity` / `workbuddy` 只读流式问答、拖拽文件安全护栏（敏感文件拦截、Git Root `cwd` 推导）及 `/doctor` 自检面板。
- **Sprint 3**：落地 SQLite WAL 与自动备份迁移器（`001_init.sql`），实现 `/t` 极简待办与 `/r` 最小堆定时提醒引擎及宠物提醒动效联动。
- **Sprint 4**：集成 `tauri-plugin-updater`（GitHub Releases `latest.json` + Minisign 签名 + 多源 Fallback）、`.petpack` 外部皮肤热加载、Local MCP Server（`127.0.0.1` + Token 鉴权）与 GitHub Actions 双端发版工作流。
