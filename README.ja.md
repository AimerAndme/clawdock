<p align="center">
  <a href="./README.md">English</a> ·
  <a href="./README.zh-CN.md">简体中文</a> ·
  <strong>日本語</strong> ·
  <a href="./README.ko.md">한국어</a>
</p>

# ClawDock 🐾

**デスクトップ常駐型の軽量 AI Agent ドック＆コンパニオン**（macOS / Windows 対応）。

画面の隅に座るシャム猫や広西田園犬の裏側で、ローカルの Agent CLI ゲートウェイが動作します。ファイルやログをペットにドラッグ＆ドロップするだけでダークなミニマル HUD が起動し、**Claude Code / Codex / Antigravity / WorkBuddy** が**読み取り専用モード**でコードを解析・ストリーミング出力します。`/t` タスク管理、`/r` タイマー通知、各 CLI の実モデル自動検出、ローカル MCP サーバーも内蔵しています。

🌐 **公式サイト＆インタラクティブデモ**: https://aimerandme.github.io/clawdock/

```text
インストーラー < 8MB · 常駐メモリ < 55MB · アイドル CPU < 0.3% · キーボード監視権限不要
```

---

## 主な特徴

- **ドラッグ＆フィード（読み取り専用解析）**：コードファイルやエラーログ、フォルダをペットにドロップするだけ。最寄りの Git ルートを `cwd` として自動推定し、機密ファイル（`.env*`, `*.pem`, `id_rsa*`）は明示的なロック解除まで送信をブロックします。5MB 超やバイナリファイルはパス参照と先頭サマリーのみ渡します。
- **マルチ CLI ゲートウェイ＆動的モデル検出**：`cc`（Claude Code）、`codex`、`antigravity`（`agy` / ACP）、`workbuddy`（ACP）、`custom` テンプレートを標準搭載。ハードコードせず、各ローカル CLI の実設定やコマンド（`~/.claude/settings.json`、`~/.codex/models_cache.json`、`agy models`、ACP ハンドシェイク）から利用可能なモデルを動的取得・キャッシュします。
- **ゾンビプロセスゼロの安全な子プロセス管理**：macOS ではログインシェル経由で GUI の `PATH` を補完。Unix プロセスグループ（`-pgid`）および Windows `JobObject` で孫プロセスまで確実に終了させ、`Stdio::null()` と 30 秒 TTFT タイムアウトでハングを防ぎます。
- **Rust 製ピクセル透過エンジン**：`64×64` 1-bit Alpha ビットマスクを Rust 側で高速判定し、透明領域は背後の IDE へ完全透過。ドラッグ接近時の `+24px` 起動オーラにより OS の `FileDrop` を確実に受け止めます。
- **ミニマル HUD＆グラフィカル設定**：フレームレス＆ドラッグ移動可能な HUD（`Alt+Space`）、`/t` Todo、`/r` リマインダー、`/doctor` 診断、コメントを壊さず `~/.pet-agent/config.toml` を更新する `/settings` 画面を搭載。
- **拡張可能なスキン＆ローカル MCP**：外部アセット不要の `SvgRig2DRenderer`（2.5D 視線追従）、`.petpack` のドロップによるホットリロード、`rive-2d` / 遅延ロード `three-3d` 用スロット、`127.0.0.1` の認証付きローカル MCP サーバーを備えています。

---

## クイックスタート（開発）

```bash
# 必要環境: Node >= 20, Rust stable
npm install
npm run tauri dev     # 2ウィンドウ開発モード（Vite HMR）
```

検証コマンド：

```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo check --manifest-path src-tauri/Cargo.toml --all-targets
```

---

## 主な操作・コマンド

| 操作 / コマンド | 説明 |
| :--- | :--- |
| **ペットへファイルドロップ** | ファイルを HUD へ渡して解析（Git ルート自動推定・機密ファイル保護付き） |
| `Alt+Space` | HUD の表示/非表示（macOS フルスクリーン空間を切り替えずに前面表示）・`Esc` で閉じる/中断 |
| `Ctrl+Tab` | Agent CLI を瞬時に切り替え（`cc` / `codex` / `antigravity` / `workbuddy`） |
| `1` `2` `3` | ファイル投入後のクイックアクション（コード解説 / デバッグ / レビュー） |
| `/model [name\|default\|refresh]` | 現在の CLI のモデル確認・切替・初期化・再検出 |
| `/t [内容]` | Todo 追加、またはチェックリスト表示（`↑↓` 選択・`Space` 完了・`D` 削除） |
| `/r <時間> <内容>` | リマインダー設定（`25m`, `2h15m`, `17:30`, `daily 09:00`）。通知時は `Enter` 完了 / `S` 10分スヌーズ |
| `/settings`（`/config`） | 設定タブを開く（ペット切替・視線追従・スリープ・CLI パス/モデル・プロキシ・MCP） |
| `/doctor` | 環境診断（PATH・各 CLI 検出状況・SQLite WAL・アップデーター・MCP） |
| `/update` | GitHub Releases の署名付きアップデートを確認・適用 |
| `/pet [id]` | ペットスキンの一覧表示・切替（例：`/pet siamese-cat`） |

---

## スキンパック（`.petpack`）＆カスタム CLI

フォルダまたは `.petpack`（zip）をペットにドロップするだけで `~/.pet-agent/pets/` にホットロードされます。カスタム CLI は `~/.pet-agent/config.toml` にテンプレートを記述するだけで追加できます（プレースホルダー：`{{prompt}}` / `{{model}}` / `{{files}}` / `{{cwd}}`）。

詳細設計仕様は [`TECHNICAL_DESIGN.md`](./TECHNICAL_DESIGN.md) を参照してください。

## ライセンス

[MIT](./LICENSE)
