# AI File Studio

大量のクリエイター向けファイル（画像・動画・音声・3D・ドキュメント・コード・プロジェクト）を、
**一覧・プレビュー・横断検索・AI整理** で扱う Windows 11 向けデスクトップアプリ。

- 実フォルダは壊さない。AIは提案し、実行はユーザーが承認する。
- AIなしでも完全なファイルマネージャーとして動作する。
- ローカルLLM（Lemonade / Ollama / LM Studio）優先。APIキーはOSの暗号化ストレージに保存。

---

## 1. 技術選定

| 領域 | 採用 | 理由 |
| --- | --- | --- |
| デスクトップ | **Electron 33** | この環境に Rust ツールチェーンが無い。Chromium の動画/音声デコード、`nativeImage.createThumbnailFromPath`（Windows シェル拡張のサムネイル取得）、`shell.trashItem`（ごみ箱）、`safeStorage`（DPAPI）がそのまま使える |
| UI | React 18 + TypeScript + Vite | 仮想スクロールを自前実装しやすい |
| 状態管理 | Zustand | 小さく、選択状態の更新コストが低い |
| ローカルDB | **SQLite (sql.js / WASM)** | ネイティブビルド不要でどの Windows でも動く本物の `.sqlite` ファイル。インデックス・タグ・AI解析・操作履歴を保持 |
| サムネイル | Windows シェルサムネイル + ディスクキャッシュ | 画像だけでなく動画の先頭フレーム・PDF・一部3DもOSが生成できる |
| 波形/スペクトログラム | Web Audio API + 自前FFT | 依存なしで実データを表示 |
| AI | OpenAI互換HTTPクライアント | Lemonade / Ollama / LM Studio / OpenAI / 任意エンドポイントを同一実装で扱う |

> Tauri を選ばなかった理由: この環境に `cargo` が無く、ビルド保証ができないこと。Electron は
> Node の `fs` を main プロセスに隔離でき、要件の「フロントとファイル処理の分離」をそのまま満たせる。

## 2. プロセス構成

```
┌─────────────────────────── Renderer (React, contextIsolation) ───────────────────────────┐
│ Toolbar / Sidebar / FileArea(仮想グリッド) / PreviewPanel / AIPanel / Settings / Logs     │
│                 状態: src/store/useStudio.ts（UIはここだけを見る）                        │
└───────────────────────────────▲──────────────────────────────────────────────────────────┘
                                │ preload.mjs: contextBridge（型付き・Promise APIのみ）
┌───────────────────────────────┴──────────── main process (Node) ──────────────────────────┐
│ main.mjs            IPC ハンドラ / ウィンドウ / appfile:// プロトコル(Range対応ストリーム) │
│ services/fs-service ページング付き一覧・stat キャッシュ・安全な移動/コピー/リネーム/ゴミ箱 │
│ services/indexer    バックグラウンド走査 → SQLite バッチ投入（UIスレッドを止めない）        │
│ services/db         sql.js による SQLite 永続化（原子的書き込み・デバウンス）              │
│ services/thumbnails キュー + ディスクキャッシュ + 同時実行数制限                          │
│ services/operations パス検証・危険操作の格下げ・Undo/Redo・重複検出(SHA-256)               │
│ services/ai/*       Provider / Tool(ホワイトリスト) / Agent(チャット, 整理案, 解析, NL検索) │
└───────────────────────────────────────────────────────────────────────────────────────────┘
```

## 3. ディレクトリ

```
electron/
  main.mjs                    起動・IPC・メディアプロトコル
  preload.mjs                 contextBridge API
  services/
    fs-service.mjs            一覧/ページング/stat/リネーム/移動/ごみ箱/ハッシュ/テキスト読み出し
    indexer.mjs               再帰スキャン → SQLite
    db.mjs                    SQLite スキーマ・検索・タグ・解析・操作ログ・設定
    thumbnails.mjs            サムネイル生成キュー + キャッシュ
    operations.mjs            操作計画・検証・実行・Undo/Redo・重複検出
    settings.mjs              safeStorage(DPAPI) によるAPIキー保管・既定設定
    ai/providers.mjs          Provider実装・能力判定・タイムアウト/エラー翻訳
    ai/tools.mjs              LLMが触れる唯一のツール群（読み取りのみ）
    ai/agent.mjs              ツールループ・整理案JSON・マルチモーダル解析・NL検索
src/
  store/useStudio.ts          アプリ状態とアクション
  components/                 Toolbar, Sidebar, FileArea, Preview, AIPanel, Settings, Dialogs
  lib/                        bridge(型), mock(ブラウザデモ), media(波形/FFT/フレーム取得), format
scripts/smoke.mjs             バックエンドのスモークテスト（node scripts/smoke.mjs）
```

## 4. SQLite スキーマ

```sql
files(path PK, name, dir, ext, kind, size, mtime, ctime, indexed_at)   -- メタデータインデックス
  index: kind, mtime, size, dir
tags(file_path, tag, source['user'|'ai'], confidence, created_at)      -- AIタグと手動タグを区別
insights(file_path PK, summary, tags, model, confidence, created_at)   -- AI解析結果
workspaces(id PK, name, icon, color, roots JSON, created_at)           -- 仮想ワークスペース
smart_views(id PK, name, icon, query JSON, created_at)                 -- 保存した検索条件
operations(id PK, at, kind, title, detail JSON, undo JSON, undone)     -- AI/手動の操作履歴
settings(key PK, value JSON)
providers(id PK, config JSON, secret BLOB)                             -- secret は DPAPI 暗号文
scan_state(root PK, at, files)
```

検索はすべてローカル SQL（`text`/`kinds`/`tags`/`minSize`/`maxSize`/`modifiedAfter`/`roots`/`untagged`）。
`roots` は LIKE メタ文字をエスケープした前方一致。ネットワークへは出ない。

## 5. AI Provider 設計

```ts
interface ProviderConfig {
  id; name; presetId; endpoint; model;
  temperature; maxTokens; audioModel?;
  local: boolean; requiresKey: boolean;
  capabilities: { text; vision; audio; json; tools; embedding? };
}
```

- `OpenAICompatibleProvider`: `chat()` / `listModels()` / `embed()` / `transcribe()` / `test()`
- 既定プリセット: **Lemonade `http://127.0.0.1:13305/api/v1`（キー不要）**、Ollama `:11434/v1`、
  LM Studio `:1234/v1`、OpenAI、任意の OpenAI 互換 API。
- `normalizeEndpoint()` は `/v1` の有無を吸収。`capabilitiesFor(model)` はモデル名から
  画像/音声/JSON/ツール対応を推定し、設定画面で上書きできる。
- マルチモーダル: 画像は base64 data URL、動画はレンダラーが `<video>`+canvas で取得した
  代表フレーム（Electron には ffmpeg が無いため）、音声は設定時に `/audio/transcriptions`。
- エラーは日本語に翻訳（401=APIキー不正、接続不可、タイムアウト、不正JSON 等）。UIは落ちない。
- APIキーは `safeStorage`（Windows DPAPI）で暗号化して `providers.secret` に保存。
  平文ファイル・ログ・レンダラーへは出さない。

## 6. AI の安全設計

**LLMはOSコマンドを実行できない。** 触れるのは `ai/tools.mjs` のツールだけで、
読み取りツールは常に許可フォルダ内に限定される:

```
list_directory / search_files / get_file_metadata / folder_summary   ← 読み取り
move_files / copy_files / create_folder / rename_file               ← 変更（承認待ち）
```

変更ツールはファイルを移動しない。`operations.mjs` で検証した操作を「承認待ち」として
チャットに積むだけで、ユーザーがカードの「実行」を押したときに初めて反映される。
またAI整理は「構造化JSONの提案」として返り、アプリ側で検証してから実行する:

```json
{ "operations": [
  { "type": "create_folder", "destination": "D:/Assets/01_Images", "reason": "画像をまとめる" },
  { "type": "move", "source": "D:/Assets/a.png",
    "destination": "D:/Assets/01_Images/a.png", "reason": "画像", "confidence": 0.95 }
] }
```

検証（`operations.mjs`）:

1. 許可フォルダ内か（`..` トラバーサル・別ドライブを拒否）— ワークスペース登録フォルダ + 設定の許可フォルダ
2. 対象が存在するか / 移動先の重複はないか（重複時は `name (1).ext`）
3. 権限・使用中・容量不足などを日本語エラーに変換し、失敗はファイル単位で報告
4. `delete` は **必ず `trash` に格下げ**（Windows ごみ箱）。完全削除はAPI自体が存在しない
5. 実行結果は `operations` テーブルに記録し、`Ctrl+Z` で Undo、`Ctrl+Shift+Z` で Redo
6. チャットの承認カードから実行した操作も同じ履歴に入り、カードの「元に戻す」または
   操作履歴の「元に戻す」で元の状態に戻せる（作成したフォルダは空なら削除される）

AI解析の低確信度（<0.6）項目は初期状態でチェックが外れ、ユーザーが明示的に選ぶまで実行されない。

## 7. UI

```
┌───────────────────────────────────────────────────────────────────┐
│ AI File Studio · 現在地                              ─  □  × 独自 │ ← フレームレス窓のタイトルバー
├───────────────────────────────────────────────────────────────────┤
│ ← → ↑ ⟳  パス      検索            表示/テーマ/AI/履歴/設定      │
├────────────┬─────────────────────────────────┬────────────────────┤
│ ⭐ ワークスペース │  📁 素材  🎞 edit_v12.mp4  🖼 thumb_A.png … │ プレビュー / AI │
│ 📂 ドライブ   │  （仮想グリッド・スライダーで拡縮）           │ 情報・タグ・AI  │
│ 🔎 スマート   │                                               │ 解析・関連      │
│ 🏷 タグ      │                                               │                │
├────────────┴─────────────────────────────────┴────────────────────┤
│ 128 ファイル / 32.4GB  選択 3件/1.2GB  種類別  サイズ ──●──       │
└───────────────────────────────────────────────────────────────────┘
```

- OSのタイトルバー／メニューバーは表示しない。フレームレス窓の上部に独自のドラッグ領域と
  最小化・最大化・閉じるボタンを描画（ダブルクリックで最大化）。ブラウザ実行時は非表示
- 右パネルはタブ風の「×」ではなく、セグメントスイッチ（プレビュー / AI）と折りたたみボタン
- 設定モーダルも下線タブではなくピル型の切り替え。閉じるは独自ボタン
- 3ペインは境界ドラッグで幅変更（狭いウィンドウでは右パネルを自動的に畳む）
- 表示: 特大/大/中/小サムネイル（96〜360px スライダーライブ変更）・リスト・詳細
- ダーク標準 / ライト / リキッドグラス（デスクトップが透けるすりガラス。設定 → 一般でぼかし・明るさ・光沢を調整）
- .clip（Clip Studio）と .ai（Illustrator）は、Windowsのサムネイルを使って一覧・プレビューに表示
- 実際のフォルダ `📁` と仮想ワークスペース `⭐`、タグ `🏷`、検索 `🔎` を明確に区別
- ショートカット: `Ctrl+F` / `Ctrl+C` `Ctrl+X` `Ctrl+V` / `Delete`（ごみ箱）/ `F2` / `Ctrl+Z`
  `Ctrl+Shift+Z` / `Space`（拡大）/ `Enter` / `← →` / `Ctrl+A` / `Ctrl+Shift+A`（AI解析）/
  `Alt+←→`（履歴）/ `F5`

## 8. 大量ファイル対策

- 一覧は **ページング**（400件ずつ）。`readdir` の名前一覧を短時間キャッシュし、
  スクロールで必要な範囲だけ `stat`（同時32・TTL 60s）
- 描画は行単位の仮想スクロール（画面外のカードは DOM に存在しない）
- サムネイルは可視カードのみ要求 → main 側でキュー（同時4）→ ディスクキャッシュ
- インデックスは main プロセスで500件バッチ投入し、都度イベントループへ譲る
- 動画/音声のメタデータは同時3までに制限したプローブキュー
- ワークスペース（複数フォルダ横断）は3秒キャッシュ
- 起動時に全サムネイルを読む処理は存在しない

## 9. 現在の実装状況（Phase）

| Phase | 内容 | 状態 |
| --- | --- | --- |
| 1 | 基本ファイルブラウザ（移動/作成/削除/リネーム/検索/仮想スクロール/コンテキストメニュー/D&D） | 実装 |
| 2 | サムネイル・プレビュー（画像/動画/音声/波形/スペクトログラム/PDF/テキスト/3D情報） | 実装 |
| 3 | ワークスペース（複数ルート横断）・スマートビュー・タグ | 実装 |
| 4 | SQLite インデックス・高速検索・重複検出 | 実装 |
| 5 | LLM Provider（Lemonade/Ollama/LM Studio/OpenAI互換）・DPAPIキー保管 | 実装 |
| 6 | AIファイル解析（マルチモーダル対応判定・進捗・タグ/説明の保存） | 実装 |
| 7 | AI整理（分析→提案→確認→実行→ログ→Undo/Redo） | 実装 |
| 8 | 重複検出・自然言語検索（NL→検索条件→ローカル検索） | 実装 |
| 9 | 性能改善（キャッシュ/仮想化/バックグラウンド処理） | 実装 |

未実装・拡張ポイント: セマンティック検索（EmbeddingはAPI層のみ）、画像類似検索、
3Dの実レンダリング、Blenderファイル内部の解析、動画のシーン分割、NAS向けスロットリング、
クラウドストレージ連携、コード署名（未署名のため SmartScreen 警告が出る）。

## 10. 実行

```bash
npm install          # 依存関係
npm run dev          # ブラウザでUIデモ（デモデータ）
npm run dev:desktop  # Vite + Electron（実ファイルシステム）
npm run build:native # Rust製のネイティブ補助（aifs-core）をビルド
npm run build        # ネイティブ補助 + 型チェック + 本番ビルド
npm run smoke        # バックエンドのスモークテスト（一覧/SQLite/安全検証）
npm run smoke:ai     # AIパイプラインのテスト（ローカルOpenAI互換モックサーバー使用）
npm run e2e:files    # 実画像/動画で一覧・サムネ・移動/コピー・ごみ箱・横断・Undo を検証
npm run e2e:lemonade # 起動中の Lemonade に実接続（一覧/推論/整理案/画像解析/NL検索）
npm start            # ビルド済み dist を Electron で起動
npm run pack         # 展開版を作る（release/win-unpacked、インストーラなし）
npm run dist         # インストーラ＋ポータブル exe を作る（release/）
npm run dist:portable # ポータブル exe だけ作る
```

`e2e:files` はユーザーの Pictures/Downloads から実ファイルを一時フォルダへコピーして検証し、
原本には触れない。`e2e:lemonade` は `AFS_MODEL` / `AFS_LEMONADE` で対象を変更できる。

データ保存先: `%APPDATA%/AI File Studio/`（`index.sqlite`, `thumbnails/`）。

## 10.5 Windows 用 exe のビルド

`npm run dist` で `release/` に次が出力される（electron-builder、`package.json` の `build` フィールド）：

| ファイル | 内容 |
| --- | --- |
| `AI-File-Studio-Setup-0.1.0.exe` | NSIS インストーラ（インストール先を選択可、デスクトップ/スタートメニューのショートカット作成） |
| `AI-File-Studio-Portable-0.1.0.exe` | インストール不要の単体起動 exe |
| `win-unpacked/` | 中身をそのまま確認/起動できる展開版 |

- アプリ本体は `app.asar` に梱包し、`sql.js` の WASM だけ `asarUnpack` で外に出している
  （`require.resolve("sql.js/dist/sql-wasm.wasm")` が asar 内パスを返しても読めるようにするため）。
- 同梱するのは `dist/`（Vite ビルド）、`electron/`、本番依存のみ。`src/` や `scripts/` は入らない。
- アイコンは `build/icon.png`（1024×1024）から electron-builder が `.ico` を生成する。
- コード署名をしていないため、配布先の PC では SmartScreen の警告が出る。
  「詳細情報 → 実行」で起動できる。署名する場合は証明書を用意して
  `CSC_LINK` / `CSC_KEY_PASSWORD` を設定してから `npm run dist` を実行する。
- パッケージ版は `app.isPackaged` が真になり、`dist/index.html` を `file://`（asar 内）から読む。
  `appfile://` プロトコルとサムネイル/ごみ箱/DPAPI は通常どおり動作する。
- インストール版・ポータブル版とも、データは `%APPDATA%/AI File Studio/` に保存される
  （アンインストールしても残る）。

## 10.6 Rust のネイティブ補助（任意）

`native/aifs-core` は Rust で書いた小さな実行ファイルで、フォルダ容量の集計を担当する。
Electron の main プロセスは `native/bin/aifs-core.exe` を見つけたときだけこれを使い、
無いときは従来どおり JavaScript で数える（無くてもアプリは動く）。

```bash
npm run build:native   # cargo build --release → native/bin/aifs-core.exe へコピー
native/bin/aifs-core.exe folder-size "L:/some/folder" 40000 5000
# → {"path":"...","bytes":150234,"files":16,"dirs":4,"complete":true,"elapsedMs":79,"native":true}
```

- 依存クレートなし（std のみ）。`Cargo.toml` の `profile.release` は `opt-level = "z"`、LTO、`strip`。
- パッケージ版には `extraResources` で `resources/native/aifs-core.exe` として入る。
- Rust が入っていない PC では `npm run build:native` が警告だけ出して終わり、ビルドは続行する。
  Rust の導入は <https://rustup.rs> の `rustup-init.exe`（`--default-toolchain stable --profile minimal`）。

## 11. 実機検証（2026-11-28 / Windows 11・Ryzen AI 9 HX 370）

**実ファイル（Pictures/Downloads の実画像・動画をコピーして使用）**

- `scripts/e2e-real.mjs` 30/30: ページング、自然順ソート、`stat`、実画像のシェルサムネイル 4/4、
  動画フレームサムネイル、ディスクキャッシュヒット、同時実行上限、SHA-256、インデックス、
  2ルート横断マージ、コピー衝突の自動リネーム、移動、AI計画の作成/移動/コピー/ゴミ箱格下げ、
  Undo/Redo、許可フォルダ外の拒否、実際のWindowsごみ箱への移動
- 実アプリ（Electron + CDP）: Pictures/ENDFIELD の実PNG 8枚がサムネイル 8/8 描画、
  選択でプレビューが実画像（2560px, `appfile://`）を表示、Downloads の実MP4が
  1920×1080 / 41:40 / `readyState 4` で再生、独自タイトルバー（34px, ボタン3つ）、
  旧タブUIが存在しないこと、設定のピル型タブ、IPC経由のコピー→Undo→移動→Undo を確認

**Lemonade（実機 `127.0.0.1:13305`, Qwen2.5-Coder-1.5B-Instruct-NPU）**

- `scripts/lemonade-real.mjs` 11/11: モデル5件取得、接続テスト＋実推論（約5.4秒で `OK`）、
  実フォルダ8件の整理案（検証済み operation、外部パスなし）、画像2件の解析（実測値ベース）、
  自然言語検索（「最近更新された画像ファイル」→ kinds=[image]）
- アプリ内でもプロバイダー登録 → 接続テスト（推論OK）→ 整理案14秒 → 画像解析を確認。
  AIパネルに「ローカルAIを使用中。データはPC外へ送信されません。」を表示
- 8BモデルはJSONが出力上限で途切れたため、再試行ロジックを追加（偽Providerで再試行2回目
  成功を確認）。8Bでの提案生成はNPUでは現実的に数分かかる

## 12. 既知の制約

- 動画コーデック情報（FPS/ビットレート）は ffprobe 相当が無いため、再生可能な範囲で
  Chromium が取得できた値のみ表示（コーデック名は非表示）。
- サムネイル生成は Windows シェル依存（`nativeImage.createThumbnailFromPath`）。mkv/avi など
  シェルがサムネイルを返さない形式はアイコン表示になる。
- `sql.js` は書き込み時に DB 全体をシリアライズする。10万件規模でも数MB程度だが、
  数百万件では `better-sqlite3` などへの差し替えを推奨（`services/db.mjs` の内部のみ）。
- パッケージング時に `node_modules/sql.js/dist/sql-wasm.wasm` を同梱する必要がある。
- ごみ箱への移動はアプリ内Undoの対象外（Windowsのごみ箱から復元）。手動の移動・コピー・
  名前変更は操作ログに記録され `Ctrl+Z` で戻せる（AI整理と同じ Undo/Redo 経路）。
- Lemonade は常駐していないモデルへの推論を 404 `No model loaded` で返すことがある。
  アプリは `POST /api/v1/load` で対象モデルを自動ロードしてから1回だけ再試行する
  （設定の接続テストも、モデル一覧に加えて実際に1回推論して確認する）。
- Lemonade の NPU チャットモデル（Qwen2.5-Coder 1.5B 等）は vision 非対応。画像解析では
  画像そのものを送らず、main プロセスで実測した寸法・平均色・明るさ・四隅色を渡して
  推測させる（`multimodal:false` と表示）。vision 対応モデルなら画像を直接送る。
- 8B級のNPUモデルは整理案のJSON生成が遅く、出力上限に達してJSONが途切れることがある。
  途切れ（`finish_reason:length`）を検出したら出力上限を上げて1回だけ再試行する。
