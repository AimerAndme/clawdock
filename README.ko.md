<p align="center">
  <a href="./README.md">English</a> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <a href="./README.ja.md">日本語</a> ·
  <strong>한국어</strong>
</p>

# ClawDock 🐾

**데스크톱 상주형 경량 AI Agent 도크 & 컴패니언** (macOS + Windows).

화면 구석에 앉아 있는 샴고양이와 광시 토종개 뒤에서 읽기 전용 로컬 Agent CLI 게이트웨이가 동작합니다. 파일이나 에러 로그를 펫에게 드래그 앤 드롭하면 미니멀한 다크 HUD가 나타나고, **Claude Code / Codex / Antigravity / WorkBuddy**가 **읽기 전용 모드**로 코드를 분석해 스트리밍합니다. `/t` 할 일, `/r` 타이머 알림, CLI별 동적 모델 탐색, 로컬 MCP 서버까지 하나로 담았습니다.

🌐 **공식 웹사이트 & 라이브 인터랙티브 데모**: https://aimerandme.github.io/clawdock/

```text
설치 파일 < 8MB · 유휴 메모리 < 55MB · 유휴 CPU < 0.3% · 키보드 감시 권한 불필요
```

---

## 주요 기능

- **드래그 & 피드(읽기 전용 분석)**: 코드 파일, 로그, 폴더를 펫 위에 드롭하면 가장 가까운 Git 루트를 `cwd`로 자동 추론합니다. 민감 파일(`.env*`, `*.pem`, `id_rsa*`)은 사용자가 명시적으로 잠금 해제하기 전까지 차단되며, 5MB 초과/바이너리 파일은 경로 참조와 헤더 요약만 전달합니다.
- **멀티 CLI 게이트웨이 & 동적 모델 탐색**: `cc`(Claude Code), `codex`, `antigravity`(`agy` / ACP), `workbuddy`(ACP) 및 `custom` 템플릿을 내장했습니다. 하드코딩 대신 로컬 환경(`~/.claude/settings.json`, `~/.codex/models_cache.json`, `agy models`, ACP 핸드셰이크)에서 실제 사용 가능한 모델을 동적으로 탐색하고 캐시합니다.
- **좀비 프로세스 없는 안전한 실행**: macOS 로그인 셸 `PATH` 자동 복구, Unix 프로세스 그룹(`-pgid`) 및 Windows `JobObject` 트리 종료, `Stdio::null()` + 30초 TTFT 타임아웃으로 멈춤과 리소스 누수를 방지합니다.
- **Rust 네이티브 픽셀 투과**: Rust 메모리 내 `64×64` 1-bit Alpha 비트마스크로 투명 영역 클릭을 IDE로 통과시키며, 드래그 접근 시 `+24px` 웨이크업 아우라로 OS `FileDrop`을 안정적으로 수신합니다.
- **미니멀 HUD & 그래픽 설정**: 상단 바로 드래그 이동 가능한 프레임리스 HUD(`Alt+Space`), `/t` 할 일, `/r` 알림, `/doctor` 자가 진단, 기존 주석을 보존하며 `~/.pet-agent/config.toml`을 수정하는 `/settings` 패널을 제공합니다.
- **확장 가능한 펫 스킨 & 로컬 MCP**: 외부 에셋이 필요 없는 `SvgRig2DRenderer`(2.5D 시선 추적), `.petpack` 드래그 핫로딩, `rive-2d` / 지연 로딩 `three-3d` 확장 슬롯, `127.0.0.1` 인증 기반 로컬 MCP 서버를 지원합니다.

---

## 빠른 시작 (개발)

```bash
# 요구 사항: Node >= 20, Rust stable
npm install
npm run tauri dev     # 듀얼 윈도우 개발 모드 (Vite HMR)
```

검증 명령:

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo check --manifest-path src-tauri/Cargo.toml --all-targets
```

---

## 사용법 & 단축키

| 동작 / 명령어 | 설명 |
| :--- | :--- |
| **펫에게 파일 드롭** | 파일/폴더를 HUD로 전달하여 읽기 전용 분석 (Git 루트 자동 추론 및 민감 파일 보호) |
| `Alt+Space` | HUD 토글 (macOS 전체 화면 앱 위에서 공간 전환 없이 표시) · `Esc` 숨기기/중단 |
| `Ctrl+Tab` | 활성 Agent CLI 전환 (`cc` / `codex` / `antigravity` / `workbuddy`) |
| `1` `2` `3` | 파일 전달 후 퀵 액션 (코드 설명 / 디버깅 / 코드 리뷰) |
| `/model [name\|default\|refresh]` | 현재 CLI 모델 확인, 전환, 기본값 복원, 실시간 재탐색 |
| `/t [내용]` | 할 일 추가 또는 체크리스트 열기 (`↑↓` 이동 · `Space` 완료 · `D` 삭제) |
| `/r <시간> <내용>` | 알림 예약 (`25m`, `2h15m`, `17:30`, `daily 09:00`); 알림 시 `Enter` 확인 / `S` 10분 미루기 |
| `/settings` (`/config`) | 설정 탭 열기 (펫 변경, 시선 추적, 절전, CLI 경로/모델, 프록시, MCP) |
| `/doctor` | 환경 자가 진단 (PATH, CLI 감지 상태, SQLite WAL, 업데이터, MCP) |
| `/update` | GitHub Releases 서명 업데이트 확인 및 설치 |
| `/pet [id]` | 펫 스킨 목록 조회 및 전환 (예: `/pet siamese-cat`, `/pet guangxi-dog`) |

---

## 스킨 팩(`.petpack`) & 커스텀 CLI

스킨 폴더나 `.petpack`(zip) 파일을 펫에게 드래그하면 `~/.pet-agent/pets/`에 자동으로 설치 및 핫로드됩니다. 커스텀 CLI는 `~/.pet-agent/config.toml`에 템플릿(`{{prompt}}`, `{{model}}`, `{{files}}`, `{{cwd}}`)을 추가해 연동할 수 있습니다.

상세 아키텍처 명세는 [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md)를 참고하세요.

## 라이선스

[MIT](./LICENSE)
