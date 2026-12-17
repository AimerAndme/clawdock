# 个人开源 Agent 桌宠项目：实施技术方案（v3.0 施工级工程规范）

> [!IMPORTANT]
> **项目定位**：常驻桌面的轻量级 **AI Agent 交互入口与效率中枢**（Desktop Agent Dock + Companion）。
> **核心原则**：极致轻量（安装包 < 8MB，常驻物理内存 < 55MB，空闲 CPU < 0.3%）、克制极客审美（键盘优先、等宽亲和）、**全链路契约化与防御性系统编程（封死跨平台透明窗口、子进程僵尸泄漏、GUI 环境变量丢失等工程深坑）**。

---

## 一、 核心技术选型（Mac + Win 轻量化栈）

| 模块 | 确定选型 | 理由与扩展预留 |
| :--- | :--- | :--- |
| **原生外壳 / 后端** | **Tauri v2 (Rust)** | 仅针对 macOS (`NSPanel` 悬浮不抢焦点) + Windows (`WS_EX_LAYERED` 透明分层) 深度优化，包体 ~5MB，Rust 原生管控 CLI 子进程生命周期。 |
| **前端 UI 框架** | **Preact (3KB)** + **TypeScript + Vite** | 保持微内核体积的同时，高效驱动流式 Markdown 输出、文件胶囊标签、Todo 面板与快捷键状态。 |
| **UI 样式体系** | **Tailwind CSS + 终端风 Design Token** | 暗黑极简 HUD（借鉴 Raycast / Linear / T3 Code），无花哨气泡装饰。 |
| **宠物渲染引擎** | **统一 `PetRenderer` 抽象层**<br/>• **MVP 首版**：`2.5D 视差骨骼/状态机 (Rive / Canvas 分层)`<br/>• **二期扩展**：`3D 引擎插件 (Three.js WebGL)` | **解决「2D 交互感弱」的顾虑**：首版用 **2.5D 视差骨骼（Rive 或多层法线/位移网格）** 即可实现丝滑的鼠标视线追踪、头部微转立体感、摸头物理回弹；同时代码层抽象 `IPetRenderer`，`manifest.json` 声明 `"engine": "2d" \| "3d"`，后期按需动态 `import('three')` 加载 `.glb/.vrm` 模型，**零侵入无缝切换 2D/3D**！ |
| **本地存储与配置** | **SQLite** + **`~/.pet-agent/config.toml`** | 结构化数据（历史会话、Todo、定时任务）入 SQLite 单文件；配置用 `config.toml` 纯文本支持热加载与 Git dotfiles 同步。 |
| **分发部署** | **GitHub Actions** | 自动构建 macOS Universal (`.dmg`) 与 Windows x64/ARM64 (`.msi` / 单文件便携 `.exe`)。 |

---

## 二、 四大核心可扩展架构设计（重点）

为了确保当前 MVP 暂定决策不会限制未来演进，系统在架构上设立**四个解耦抽象边界**：

```mermaid
flowchart TB
    subgraph StageWindow["Window 1: Pet Stage (常驻透明穿透窗)"]
        R_API["IPetRenderer 统一渲染接口"]
        R_2D["2D/2.5D Renderer (MVP 默认)<br/>Rive 状态机 / 分层视差追踪"]
        R_3D["3D Renderer (扩展预留 / 懒加载)<br/>Three.js / GLTF / VRM"]
        R_API --> R_2D
        R_API -.->|manifest 声明切换| R_3D
    end

    subgraph PanelWindow["Window 2: Command HUD (按需唤醒极简面板)"]
        UI_Chat["流式问答 & 文件投喂标签"]
        UI_Perm["Permission Gate 插槽<br/>(MVP: 只读锁 | 扩展: 读写审批卡片)"]
        UI_Task["极简 Todo (/t) & 定时提醒 (/r)"]
    end

    subgraph RustCore["Rust 核心调度层 (Tauri v2)"]
        Sensor["InputSensorBus 传感总线<br/>• CursorTracker (MVP: 鼠标坐标/眼神跟随)<br/>• AgentStateSensor (MVP: CLI 运行态联动)<br/>• GlobalInputHook (预留: 键鼠敲击监听插件)"]
        
        Router["AgentAdapter 统一网关 + PermissionPolicy"]
        
        subgraph Providers["内置四大 Agent CLI 驱动 + 自定义扩展"]
            P1["Claude Code<br/>(cc)"]
            P2["Codex CLI<br/>(codex)"]
            P3["Antigravity<br/>(agy / acp)"]
            P4["WorkBuddy / CodeBuddy<br/>(workbuddy)"]
            P5["Custom CLI<br/>(config.toml 模板)"]
        end

        Sched["Scheduler & SQLite + Local MCP Server"]
    end

    Sensor -->|归一化事件| R_API
    PanelWindow <-->|Tauri IPC Channel| Router
    PanelWindow <--> Sched
    Router --> P1 & P2 & P3 & P4 & P5
    Router -->|状态变更| Sensor
```

---

### 1. 渲染扩展层：为什么 2.5D 先行 + 2D/3D 双引擎可切换？

> [!TIP]
> **打消你对「2D 交互效果弱」的顾虑**：传统静态帧序列（GIF 式）确实呆板，但现代 **Rive 状态机 / 2.5D 骨骼网格** 完全不同——它把「眼珠、眼皮、耳朵、脸颊、身体、尾巴」分层绑定到鼠标 `(normX, normY)` 参数轴上：鼠标滑过屏幕时，**暹罗猫和广西田园犬的头部会产生具备景深视差的立体微转，耳朵随鼠标靠近竖起，点击头部有物理弹性形变**，交互灵动感直逼 3D Live2D，但内存和体积只有 Three.js 的 1/10！

**双引擎无缝切换规范**：
前端定义统一的 `IPetRenderer` 接口，宠物舞台不关心底层是 Canvas 2D、Rive 还是 Three.js：

```typescript
// src/windows/pet/renderer/types.ts
export type EngineType = 'svg-rig-2d' | 'rive-2d' | 'sprite-2d' | 'three-3d';

export type PetState =
  | 'idle'          // 呼吸、眨眼、偶发小动作
  | 'drag_hover'    // 拖着文件靠近：竖耳/张嘴准备接文件
  | 'thinking'      // Agent 正在分析输出中
  | 'done'          // 分析完成微提示
  | 'error'         // CLI 报错：歪头/炸毛
  | 'remind'        // Todo / 定时提醒触发
  | 'sleep';        // 免打扰休眠

export interface IPetRenderer {
  mount(container: HTMLElement, manifest: PetManifest): Promise<void>;
  /** 鼠标归一化坐标 (-1 ~ 1)，驱动 2.5D 视差转头或 3D 骨骼 LookAt */
  setLookTarget(nx: number, ny: number): void;
  /** 切换核心行为状态 */
  transitionTo(state: PetState, payload?: Record<string, unknown>): void;
  /** 导出 64x64 1-bit 不透明掩码同步给 Rust 层（用于脱离 WebView 的原生级鼠标穿透判定） */
  exportAlphaBitmask(): Uint32Array;
  dispose(): void;
}
```
- **破解「美术资产冷启动死锁」**：编码 Agent（如 cc/codex）无法直接捏出 Rive 编辑器专用的二进制 `.riv` 文件。因此首版内置 **`SvgRig2DRenderer`（参数化矢量分层 + 弹簧阻尼物理骨骼）** 作为零外部依赖基座，纯代码即可直接生成高辨识度、眼神丝滑跟随的**暹罗猫**与**广西田园犬**，Day 1 即可闭环联调；同时支持随时拖入专业美术制作的 `.riv`（`Rive2DRenderer`）或懒加载 `.glb/.vrm`（`ThreePetRenderer`，`await import('three')`）。

---

### 2. Agent CLI 适配层：原生内置 `cc` / `codex` / `antigravity` / `workbuddy`

Rust 侧定义统一的 `AgentDriver` Trait，将不同 CLI 的启动参数、只读沙箱标志（Read-Only Flag）、流式解析协议（ACP JSON-RPC 或 Stream JSON / Stdout）彻底屏蔽在适配器内：

| Agent 标识 | 对应 CLI | MVP「只读分析/问答模式」适配策略 | 协议支持（预留读写升级） |
| :--- | :--- | :--- | :--- |
| **`cc`** | Claude Code (`claude`) | 启动时注入只读工具白名单：`claude -p --output-format stream-json --allowedTools "Read,Glob,Grep,LS"`，支持 `--resume <session_id>` 多轮追问 | 支持 Stream-JSON & ACP Wrapper |
| **`codex`** | OpenAI Codex (`codex`) | 启动只读沙箱策略：`codex exec --sandbox read-only --json`（禁止写文件与危险命令，纯分析代码与答疑） | 支持 Headless JSON 事件流 & ACP |
| **`antigravity`** | Antigravity (`agy` / ACP) | 通过 `acp` 标准 JSON-RPC 握手启动会话，在客户端 Capability 拦截器中自动拒绝写入类 Tool Call，仅放行读取与检索 | 原生 ACP (Stdio JSON-RPC) |
| **`workbuddy`** | WorkBuddy / CodeBuddy CLI | 支持 ACP 模式或非交互打印模式（传入只读 Prompt 约束与无写入权限 flag），解析流式响应块 | ACP / Stdio Stream 双模兼容 |
| **`custom`** | 任意第三方 CLI | 用户在 `config.toml` 配置命令行模板（如 `opencode`、`gemini`、`aider`），通过占位符 `{{prompt}}` `{{files}}` `{{cwd}}` 接入 | 通用进程 Stdout 流读取 |

#### 权限策略机（`PermissionPolicy` —— MVP 只读，一键解锁未来读写）
不要把「只读」写死在业务逻辑里，而是在 Rust `AgentSession` 中内置三级策略枚举：
1. `Policy::ReadOnly` **(MVP 默认激活)**：
   - 启动 CLI 时自动附加各 CLI 原生的只读/沙箱参数；
   - 若走 ACP 协议收到 `fs/write_text_file` 或 `terminal/create` 请求，网关层直接返回拒绝（`"Read-only mode active"`），前端无需写复杂的审批弹窗，**绝对安全、响应极快**。
   - Agent 给出的代码修改建议以 Markdown 代码块 / Diff 展示，提供 `[Copy Code]` `[Copy Patch]` 快捷按钮。
2. `Policy::AskOnMutate` **(二期预留)**：遇到写文件/跑命令挂起 JSON-RPC 请求，前端 HUD 底部滑出 `[Y 允许] [N 拒绝]` 确认条。
3. `Policy::AutoApproveSafe` **(高阶预留)**：用户自定义白名单命令直通。

---

### 3. 输入传感总线（`InputSensorBus` —— 零侵入系统权限起步）

针对第 4 点确认，我们在 Rust 层设计插件化的传感器总线，**MVP 完全不需要向 macOS 申请敏感的「辅助功能 / 键盘监控」权限**（安装即用，零隐私顾虑）：

| 传感器模块 | MVP 状态 | 实现方式（跨 Mac / Win） | 驱动的宠物表现 |
| :--- | :--- | :--- | :--- |
| **`CursorTracker`** | **开启** | 轻量定时获取全局鼠标坐标（macOS `NSEvent::mouseLocation` / Win32 `GetCursorPos`，**无需任何系统特殊权限**！仅在宠物可见且未休眠时以 30fps 采样，鼠标静止时自动降频至 2fps 省电） | 暹罗猫 / 广西田园犬的眼球与头部丝滑朝向你的鼠标位置；鼠标靠近时摇尾巴/微眯眼。 |
| **`AgentStateSensor`** | **开启** | 订阅内部 Rust `AgentManager` 与 `Local MCP` 事件流 | **空闲**：趴着呼吸；**投喂悬停**：竖耳张嘴；**CLI 思考/检索文件**：专注盯屏幕/翻书小动效；**回答完毕**：抬头轻叫/亮角标。 |
| **`KeyboardHookSensor`** | **预留扩展槽 (`feature = "input-hook"`)** | 预留 Cargo feature 与 `SensorTrait` 接口。未来想加「敲键盘跟着拍爪子」时，作为可选开关动态申请权限加载，不影响主干纯净度 | 预留 `on_key_beat()` 动画触发点。 |

---

### 4. 核心交互流设计（简洁、极客、零废话）

#### 场景 A：拖拽文件/目录投喂分析
1. **拖入**：从 Finder / 资源管理器 / VS Code 拖出 `auth.ts` + `error.log` 移到广西田园犬/暹罗猫身上。
2. **接盘反馈**：宠物触发 `drag_hover`（竖耳朵/张嘴），松手后瞬时在宠物侧上方弹出 **暗黑极简 HUD 面板**。
3. **上下文就绪**：
   - 顶部状态栏自动锁定：`[cc ▾] [Read-Only] [cwd: ~/workspace/my-repo (git)]`（按 `Ctrl+Tab` 可秒切 `cc` / `codex` / `antigravity` / `workbuddy`）。
   - 输入框内已挂载胶囊：`@src/auth.ts` `@logs/error.log`。
   - 下方单行快捷键提示：`[1] 解释逻辑  [2] 排查报错  [3] 代码审查  或直接输入问题...`
4. **流式输出与后台托管**：
   - 按回车后，CLI 流式输出排查结论（期间若在读其他关联文件，底部单行灰字滚动 `Reading src/config.ts...`）。
   - 如果分析较慢，你可以按 `Esc` 收起面板继续写代码——**宠物保持「思考中」动效，分析完瞬间切换「完成态」并在头顶显示 `[✓]` 微角标**，点一下即可查看完整报告！

#### 场景 B：极速待办（Todo）与定时提醒（Reminder）
同一套 HUD 输入框，通过极客最习惯的 Slash 指令直达，无需切复杂菜单：
- `/t 下午 review 小王的 PR` -> 存入本地待办，宠物底座旁可选显示极简计数小点。
- `/t`（直接回车）-> 展开清爽的单色 Checklist，支持 `↑/↓` + `Space` 勾选完成。
- `/r 30m 查看预发环境部署状态` 或 `/r 18:00 提交日报` -> Rust 最小堆定时器精准触发，到点时猫拍屏幕 / 狗摇尾巴 + HUD 弹出单行提醒（`[Enter 知道了]` `[S 延后10m]`）。

---

## 三、 配置文件设计示例（`~/.pet-agent/config.toml`）

开箱自动探测系统环境变量 `PATH` 里的 `claude`、`codex`、`agy`、`workbuddy`，同时允许程序员高度定制：

```toml
[general]
active_pet = "guangxi-dog"        # 默认可选: "siamese-cat" | "guangxi-dog"
hotkey_toggle = "Alt+Space"       # 全局唤出/收起 HUD
theme = "dark-mono"               # 极简暗黑终端风
eye_tracking = true               # 鼠标眼神跟随

[permission]
mode = "read-only"                # MVP 固定只读; 预留 "ask-on-mutate" | "auto"

[agents]
default = "cc"

[agents.providers.cc]
enabled = true
bin = "claude"
adapter = "claude-stream-json"
readonly_args = ["-p", "--output-format", "stream-json", "--allowedTools", "Read,Glob,Grep,LS"]

[agents.providers.codex]
enabled = true
bin = "codex"
adapter = "codex-jsonl"
readonly_args = ["exec", "--sandbox", "read-only", "--json"]

[agents.providers.antigravity]
enabled = true
bin = "agy"
adapter = "acp-stdio"

[agents.providers.workbuddy]
enabled = true
bin = "workbuddy"
adapter = "acp-stdio"             # 同时支持回退 cli-stream 模式

# 预留自定义快捷动作（拖入文件后按 1/2/3 触发）
[[quick_actions]]
key = "1"
label = "解释代码"
prompt = "请用简洁要点解释所附文件的核心职责、关键调用链与潜在边界问题："

[[quick_actions]]
key = "2"
label = "排查问题"
prompt = "请结合上下文只读排查报错或潜在 Bug 根因，并给出修复代码片段："
```

---

## 四、 工程目录与模块拆分（便于分发给编码 Agent 并行施工）

目录按高内聚低耦合划分，**非常适合接下来你拆给不同的编码 Agent（如 cc / codex）分模块并行执行**：

```text
pet-agent/
├── package.json
├── vite.config.ts               # 多页面构建入口 (pet.html + hud.html)
├── src/
│   ├── shared/                  # 前后端共享 TS 类型 (IPC 事件、Agent 消息流、Todo 模型)
│   ├── windows/
│   │   ├── pet/                 # 【模块 A】透明宠物窗
│   │   │   ├── renderer/        # IPetRenderer 接口 + Rive2DRenderer + (预留 Three3DRenderer)
│   │   │   └── hitbox.ts        # Alpha 像素采样 -> 动态开关鼠标穿透
│   │   └── hud/                 # 【模块 B】极简交互面板窗
│   │       ├── ChatView.tsx     # 流式问答、Agent 切换器、文件胶囊、Quick Actions
│   │       ├── TaskView.tsx     # /t 待办清单 & /r 定时提醒列表
│   │       └── CommandInput.tsx # Slash 指令解析与键盘导航
├── src-tauri/
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs
│       ├── window/              # 【模块 C】Mac NSPanel + Win32 透明置顶/多屏坐标记忆
│       ├── sensors/             # 【模块 D】InputSensorBus (无权限鼠标采样 + 状态联动 + 预留 Hook)
│       ├── agents/              # 【模块 E】Agent 网关 + PermissionPolicy
│       │   ├── mod.rs           # AgentDriver Trait 定义
│       │   ├── claude.rs        # cc 适配器
│       │   ├── codex.rs         # codex 适配器
│       │   ├── acp.rs           # antigravity & workbuddy ACP/Stdio 通用适配器
│       │   └── custom.rs        # 自定义模板命令适配器
│       ├── tasks/               # 【模块 F】SQLite 存储 + 最小堆定时提醒引擎 + DB Migration
│       ├── updater/             # 【模块 I】GitHub Releases 自动更新检查 + 多源镜像回退
│       └── mcp/                 # 【模块 G】预留轻量 Local MCP Server (双向驱动宠物状态)
└── assets/pets/                 # 【模块 H】宠物开放资产包 (内置默认 + 支持用户目录热加载)
    ├── siamese-cat/             # 暹罗猫 manifest.json + 2.5D 状态动画资源
    └── guangxi-dog/             # 广西田园犬 manifest.json + 2.5D 状态动画资源
```

---

## 五、 GitHub 开源迭代与用户平滑更新方案（零服务器成本）

在 GitHub 上维护桌面开源软件，**「发版成本低」** 和 **「用户更新不丢配置、不翻车」** 是生命线。Tauri v2 官方原生支持直接基于 **GitHub Releases 静态文件** 做应用内热更新，完全不需要你自己买服务器搭更新后台。

整体设计分为 **应用内自动更新**、**程序员包管理器渠道**、**本地数据平滑迁移** 和 **国内网络/证书避坑** 四层：

### 1. 应用内一键无感更新（`tauri-plugin-updater` + GitHub Releases）

```mermaid
sequenceDiagram
    participant Dev as 开发者 (你)
    participant GHA as GitHub Actions (tauri-action)
    participant GHR as GitHub Releases
    participant App as 用户端桌宠 App

    Dev->>GHA: git tag v0.2.0 && git push --tags
    GHA->>GHA: 并行编译 Mac (Universal) + Win (x64/ARM64)<br/>使用 TAURI_SIGNING_PRIVATE_KEY 对更新包签名
    GHA->>GHR: 自动发布 Release 附件 + 生成静态清单 latest.json
    App->>GHR: 启动后延迟 10s / 每 24h 静默请求 latest.json
    GHR-->>App: 发现新版本 v0.2.0 (含更新日志与签名)
    App->>App: HUD 底部状态栏显示克制提示: [↑ v0.2.0 可用 · 回车更新]
    App->>GHR: 后台流式下载 (~5MB 仅需 1~2 秒) + 公钥校验防篡改
    App->>App: 自动替换二进制并原地重启恢复窗口位置
```

- **绝对克制的更新交互（不弹窗打断写代码）**：
  - 绝不在用户敲代码时强行弹系统级大模态框！
  - 检测到新版本后，仅在系统托盘图标和 HUD 面板右下角亮起极简角标 `[↑ v0.2.0]`（或支持输入 `/update` 查看 GitHub Release Notes），用户点一下或按快捷键确认后，几秒内完成下载替换并原地重启，暹罗猫/田园犬回到原屏幕坐标。
- **强制签名防供应链投毒（免费）**：
  - 使用 `tauri signer generate` 生成一对免费的 **Minisign 公私钥**。公钥写死在 `tauri.conf.json`，私钥存放在你仓库的 GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY`)。即便更新源被劫持，签名对不上客户端也会拒绝安装。

### 2. 程序员最爱的包管理器更新渠道（推荐同步提供）
程序员极度习惯命令行升级，在 GitHub Release workflow 最后加一步自动提交版本号即可支持：
- **macOS (`Homebrew Tap`)**：维护一个 `homebrew-tap` 仓库，用户首次 `brew install --cask <你的用户名>/tap/pet-agent`，后续跟着日常 `brew upgrade` 就能顺手更新。
- **Windows (`Scoop` / `WinGet`)**：自动更新 Scoop Bucket JSON 清单，Windows 程序员一行 `scoop update pet-agent` 搞定（且天然规避 Windows SmartScreen 拦截）。

### 3. 个人开源必踩的两个现实坑 & 架构级解法

> [!WARNING]
> **坑 1：macOS 苹果开发者证书（$99/年）与覆盖更新问题**
> - **现实情况**：如果不买苹果每年 $99 的 Developer ID 证书做公证（Notarization），用户首次从 GitHub 下载 `.dmg` 打开会提示「无法验证开发者 / 已损坏」。
> - **零成本开源解法**：
>   1. GitHub Actions 编译 macOS 产物时，必须执行 **`codesign --force --deep --sign -`（Ad-hoc 临时签名）**——这样 Apple Silicon (M1~M4) 芯片不会报二进制签名损坏，且 **`tauri-plugin-updater` 应用内自动替换 `.app` 目录后能直接正常启动，不再触发首次隔离弹窗**！
>   2. Homebrew Cask 脚本配置加上 `--no-quarantine` 参数（开源桌面工具通用做法），用 `brew` 安装的用户全程零拦截。后期项目火了再决定是否上付费苹果签名。

> [!TIP]
> **坑 2：国内用户直连 GitHub Releases 下载超时 / 失败**
> - `tauri.conf.json` 与 `config.toml` 的 `updater.endpoints` 支持配置**多源数组（自动 Fallback）**：
>   1. 主源：`https://github.com/<owner>/<repo>/releases/latest/download/latest.json`
>   2. 备源：支持通过 Cloudflare Pages / GitHub Pages 镜像 `latest.json`，或在 `config.toml` 允许用户配一行 `github_proxy = "https://ghfast.top/"`（代理加速前缀），同时自动复用用户本机的 `HTTPS_PROXY` 环境变量。请求失败时完全静默忽略，绝不卡死主进程。

### 4. 版本迭代中的数据、配置与皮肤兼容（重中之重）

软件频繁发版升级，**绝不能把用户的 `config.toml`、待办数据或自己配的 CLI 搞崩**：

1. **程序与用户数据物理隔离**：
   - 二进制安装在 `/Applications` 或 `AppData/Local`，而所有用户资产固定存放在 `~/.pet-agent/`（配置 `config.toml`、数据库 `data.db`、自定义宠物包 `pets/`）。应用升级只替换二进制，不动用户目录分毫。
2. **`config.toml` 向后兼容（绝不覆盖用户注释）**：
   - 顶层保留 `schema_version = 1`。
   - Rust 反序列化全部结构体字段加上 `#[serde(default)]`：当你 `v0.3.0` 新增了配置项（比如新增 `3d_quality`），老用户的旧 `config.toml` 缺这个字段也能直接用默认值平滑启动，不会报错崩溃；同时提供 `/config doctor` 提示可新增的字段，而不暴力重写文件毁掉用户手写的注释。
3. **SQLite 自动增量迁移（Schema Migration）**：
   - Rust 启动时检查 SQLite `PRAGMA user_version`，自动按序执行内置的 `migrations/001_init.sql`、`002_add_reminder_cron.sql`……升级前自动在同目录备份一份 `data.db.bak`，确保万无一失。
4. **「引擎二进制」与「宠物资产包」解耦热更新**：
   - 内置默认的暹罗猫、广西田园犬打包在软件内；同时启动时扫描 `~/.pet-agent/pets/*`。
   - 这意味着未来你或社区网友优化了狗狗的新动画、新增了一只橘猫或 3D 模型包，**甚至不需要发新版软件二进制**——用户直接把皮肤包拖给桌宠（识别 `.petpack` / 文件夹自动解压到 `~/.pet-agent/pets/`）即可热加载切换！

---

## 六、 桌面端底层深坑封堵与系统级工程契约（施工必读）

普通 Web 方案在桌面端落地的最大死因是忽视操作系统底层边界。编码实现时**必须严格遵循以下 6 项系统级工程规范**：

### 1. 透明穿透与「鼠标移回 / 文件拖入」死锁破解（Rust 原生 Bitmask 命中引擎）
- **底层死锁陷阱**：一旦调用 Tauri `set_ignore_cursor_events(true)`（macOS `ignoresMouseEvents` / Win32 `WS_EX_TRANSPARENT`），**WebView 会彻底收不到任何 DOM `mousemove` 和 `dragover` 事件**！如果把像素命中检测只写在前端 JS 里，窗口一旦穿透就再也醒不过来，拖文件过去也会直接漏到桌面。
- **工程级解法**：
  1. 前端宠物姿态变化时，向 Rust 同步一个极小的 **`64×64` 1-bit Alpha 掩码（仅 512 Bytes）**。
  2. Rust `CursorTracker` 利用已有的全局鼠标坐标 `(gx, gy)` 换算到宠物窗口局部坐标，在 Rust 内存中直接查表（耗时 `< 1μs`，零 IPC 往返）：
     - 命中非透明像素 -> Rust 主动设 `ignore_cursor_events(false)`，此时可点击、可右键、可拖拽移动宠物；
     - 移出到透明像素 -> Rust 主动设 `ignore_cursor_events(true)`，100% 穿透给底层 IDE。
  3. **系统级文件拖拽唤醒光环（Drag Aura）**：当检测到系统处于鼠标左键按住拖拽状态（`NSEvent::pressedMouseButtons` / `GetAsyncKeyState(VK_LBUTTON)`）且光标进入宠物外扩 `+24px` 感应圈时，提前解除穿透并触发 `drag_hover` 张嘴/竖耳动画，确保 OS `FileDrop` 100% 稳稳接住文件！

### 2. CLI 子进程宿主三大铁律（PATH 恢复 / 进程树防泄漏 / 防交互挂起）
- **铁律 A：macOS GUI 启动 `PATH` 丢失恢复**
  - 用户从 Finder / 开机自启打开 `.app` 时，系统默认 `PATH` 只有 `/usr/bin:/bin`，根本找不到 `nvm / fnm / homebrew / ~/.local/bin` 下的 `claude`、`codex`、`agy`、`workbuddy`。
  - **解法**：Rust 启动阶段执行一次登录态 Shell 嗅探（`$SHELL -ilc "env"`，设 `1500ms` 超时兜底常见路径如 `/opt/homebrew/bin`、`~/.cargo/bin`、`~/.npm-global/bin`），同时支持 `config.toml` 手动指定绝对路径。
- **铁律 B：跨平台进程树强杀（零僵尸/孤儿进程泄漏）**
  - `claude` 或 `codex` 运行时会派生 `node`、`ripgrep` 等孙进程。直接调 `child.kill()` 只杀父壳，孙进程会变成后台僵尸狂吃内存；Windows 下调 `.cmd` 脚本还会闪现黑框。
  - **解法**：
    - **Windows**：用 `which` crate 解析 `.cmd/.exe` 真实入口，强制附加 `CREATE_NO_WINDOW (0x08000000)`；并将子进程绑定到内核 **Win32 `JobObject` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)**——无论用户按 `Esc` 中断还是桌宠意外崩溃，操作系统内核自动瞬秒整棵进程树。
    - **macOS**：子进程使用 `process_group(0)` 独立进程组启动；中断时发送 `SIGTERM -> 等待 800ms -> SIGKILL` 给整个负进程组 `-pgid`。
- **铁律 C：防 `stdin` 交互死锁与首包超时熔断**
  - 若某个 CLI 登录态过期在终端弹 `Please login (y/n):`，后台进程会永久挂起。
  - **解法**：Headless 只读模式下强制设置 `Stdio::null()` + 注入 `CI=1` / `TERM=dumb` 环境变量使其快速报错返回而非挂起等待；同时内置 **30s 首事件超时熔断（TTFT Watchdog）**，超时自动提示用户运行 `/doctor` 检查 CLI 登录状态。

### 3. 多显示器异构 DPI、全屏空间与 HUD 四象限防越界算法
- **macOS 全屏 IDE 不跳空间**：宠物窗与 HUD 窗均采用原生 `NSPanel`（`NSWindowStyleMaskNonActivatingPanel`）+ `CanJoinAllSpaces | FullScreenAuxiliary`。保证你在全屏写 VS Code / Cursor 时，按 `Alt+Space` 能在当前全屏画面直接浮出 HUD，**绝不会把屏幕强制切回主桌面**。
- **四象限碰撞翻转定位**：宠物可被拖到任意副屏的任意角落。唤出 HUD（默认宽 `440px`、最大高 `520px`）时，Rust 读取宠物当前所在 `Monitor` 的 `work_area`（扣除菜单栏与 Dock/任务栏）及 `scale_factor`（适配 Win 125%/150% 与 Mac Retina 2x）：
  - 默认锚定宠物**右上方**；若右侧空间 `< 456px` 自动向左翻转；若上方空间不足自动向下对齐，确保 HUD 永远 100% 落在可视工作区内。

### 4. 文件投喂安全护栏（Context Harvester Guardrails）
防止手滑拖入敏感凭证或超大目录把 Token 烧穿或卡死进程：
1. **敏感凭证拦截**：正则匹配 `.env*`、`*.pem`、`*.key`、`id_rsa*`、`*credentials*`、`*.sqlite`。拖入时胶囊标红锁死 `[🔒 敏感文件已拦截]`，除非用户显式点击解锁，否则绝不传给外部 CLI。
2. **大文件与垃圾目录过滤**：拖入文件夹时自动忽略 `.git/`、`node_modules/`、`target/`、`dist/`；单文件 `> 5MB` 或二进制文件（图片除外，支持多模态的 CLI 可传图）**仅向 CLI 传递文件路径与元信息（行数/大小/头部摘要）**，严禁前端或 Rust 把几百 MB 文件直接读入内存拼字符串！
3. **多文件 `cwd` 推导规则**：单文件向上找最近的 `.git` 根目录（找不到则取父目录）；同仓库多文件取公共 Git 根；跨仓库多文件取最近公共父目录并在 HUD 顶栏高亮提示 `cwd`。

### 5. 核心数据表结构（SQLite DDL）与高频流式 IPC 契约

#### SQLite 初始化表结构（`migrations/001_init.sql`，开启 `WAL` 高并发模式）
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Agent 历史会话表（支持多轮 resume）
CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,          -- 'cc' | 'codex' | 'antigravity' | 'workbuddy'
    external_sid  TEXT,                   -- CLI 原生 session_id (用于 --resume)
    cwd           TEXT NOT NULL,
    title         TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);

CREATE TABLE messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role          TEXT NOT NULL,          -- 'user' | 'assistant' | 'system'
    content       TEXT NOT NULL,
    attachments   TEXT NOT NULL DEFAULT '[]', -- JSON 数组: 投喂的文件路径列表
    status        TEXT NOT NULL,          -- 'streaming' | 'done' | 'error' | 'aborted'
    created_at    INTEGER NOT NULL
);

-- 极简待办表 (/t)
CREATE TABLE todos (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    content       TEXT NOT NULL,
    context_path  TEXT,                   -- 可选关联的代码文件/目录
    done          INTEGER NOT NULL DEFAULT 0,
    priority      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    completed_at  INTEGER
);

-- 定时提醒表 (/r)
CREATE TABLE reminders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    message       TEXT NOT NULL,
    trigger_at    INTEGER NOT NULL,       -- Unix 毫秒时间戳 (Rust 最小堆按此排序)
    cron_expr     TEXT,                   -- 可选周期表达式 (如每日站会提醒)
    status        TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'fired' | 'dismissed'
    created_at    INTEGER NOT NULL
);
CREATE INDEX idx_reminders_pending ON reminders(status, trigger_at);
```

#### 高频流式传输契约（弃用全局广播 `emit`，采用 Tauri v2 `ipc::Channel`）
CLI 流式吐 Token 频率极高（每秒数十次），严禁使用低效且污染双窗口的全局 `app.emit`，统一使用 **Tauri v2 专属单向高速通道 `tauri::ipc::Channel<AgentStreamEvent>`**（带 16ms 帧合并节流）：
```rust
#[derive(Clone, serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentStreamEvent {
    SessionStarted { session_id: String, provider: String, cwd: String },
    TextDelta { delta: String },
    ToolActivity { tool: String, target: String }, // 如 Reading src/main.rs (只读态可视化)
    Completed { external_sid: Option<String>, duration_ms: u64 },
    Error { code: String, message: String, hint: Option<String> },
}
```

### 6. 本地安全、可观测性（`/doctor`）与硬性性能验收红线（SLA）
- **Local MCP Server 本地防越权安全**：若开启本地 HTTP/SSE MCP 接口，**强制仅绑定 `127.0.0.1`**，校验 `Origin` Header 阻断浏览器网页 DNS Rebinding / CSRF 攻击，并在 `~/.pet-agent/mcp.token`（权限 `0600`）生成本地鉴权 Token。
- **内置 `/doctor` 一键诊断与环形日志**：Release 包无终端窗口，排障全靠内置 `/doctor` 指令（1 秒自检输出：探测到的 Shell `PATH`、`cc/codex/agy/workbuddy` 可执行文件路径与版本号、SQLite 状态、更新源连通性）；后台日志使用 `tracing-appender` 写入 `~/.pet-agent/logs/pet.log`（单文件上限 5MB，最多保留 2 份，绝不撑爆磁盘）。
- **硬性量化验收红线（交付验收标准）**：
  - **安装包体积**：macOS `.dmg` `< 8MB`，Windows `.msi/.exe` `< 7MB`（开启 `lto = true`, `codegen-units = 1`, `opt-level = "z"`, `strip = true`）。
  - **常驻内存（RSS）**：双窗口初始化后静置 `< 55MB`。
  - **CPU 占用**：鼠标静止降频态 `< 0.3%`；鼠标移动眼神跟随激活态 `< 1.5%`；免打扰 `sleep` 态 `≈ 0.0%`。
  - **响应延迟**：`Alt+Space` 唤出 HUD 首帧渲染 `< 30ms`；中断 Agent 后 1 秒内子进程树残留数 **`= 0`**。

---

## 七、 可直接执行的开发里程碑（4 个 Sprint）

1. **Sprint 1（底座 + 原生穿透引擎 + 萌宠上桌）**：
   - 初始化 Tauri v2 + Preact 双窗口（Mac `NSPanel` / Win 分层透明）+ 四象限自适应定位；
   - 实现 Rust `64×64` Alpha Bitmask 像素穿透引擎 + 拖拽唤醒光环 + 零权限 `CursorTracker`；
   - 落地 `IPetRenderer` 与零依赖 `SvgRig2DRenderer`（**暹罗猫 & 广西田园犬** 2.5D 眼神跟随 + 状态机切换，预留 Rive/3D 插槽）。
2. **Sprint 2（四大 Agent 只读网关 + 进程树安全托管 + 拖拽投喂）**：
   - 实现 GUI Login Shell `PATH` 恢复、`config.toml` 解析、Win `JobObject` / Unix 进程组强杀机制；
   - 打通 `cc`、`codex`、`antigravity`、`workbuddy` 四大驱动 + 投喂安全护栏 + `ipc::Channel` 流式输出 + `/doctor` 自检面板。
3. **Sprint 3（效率闭环：Todo + 定时提醒 + SQLite WAL 迁移底座）**：
   - 落地 `001_init.sql` 与自动备份迁移器，完成 `/t` 待办与 `/r` 最小堆定时提醒（含系统休眠唤醒时间校准）及宠物动效联动。
4. **Sprint 4（GitHub Actions 自动发版 + 签名热更新 + 皮肤包热加载）**：
   - 集成 `tauri-plugin-updater` + Minisign 签名校验 + Mac Ad-hoc 签名 + 多源镜像 Fallback；
   - 打通 `.petpack` 外部皮肤包拖入热加载与 Local MCP Server，完成性能 SLA 压测并正式开源发布。
