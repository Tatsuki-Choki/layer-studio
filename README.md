# Layer Studio

Layer Studioは、macOS 26を意識したLiquid Glass調のUIで使える、ローカル専用のブラウザデザインエディタです。ブラウザと`layerctl` CLIは同じFastify APIと`DocumentV1`形式を利用し、CLIからの変更もWebSocket経由でブラウザへ即時反映されます。

## 必要環境

- Node.js 22
- pnpm 10.13.1（`packageManager`で固定）
- macOS、Linux、Windowsの最新ブラウザ（Safari、Chrome、Edge、Firefox）

## セットアップと起動

```bash
corepack enable
pnpm install
```

開発時はAPIサーバーとViteをまとめて起動します。

```bash
pnpm dev
```

- Web UI: `http://127.0.0.1:5173`
- API / WebSocket: `http://127.0.0.1:4310`

本番相当のローカル起動では、先にWebとCLIをビルドしてからサーバーを起動します。

```bash
pnpm build
pnpm start
```

ビルド後は`http://127.0.0.1:4310`でWeb UIとAPIの両方を利用できます。CLIから起動し、そのままブラウザを開くこともできます。

```bash
pnpm exec layerctl serve --open
pnpm exec layerctl serve --open --data-dir ./layer-studio-data
```

## CLIの主な使い方

以下の`<DOCUMENT_ID>`と`<LAYER_ID>`は、作成・一覧表示で得られたUUIDに置き換えてください。

```bash
# 文書の作成・確認
pnpm exec layerctl document create --name "新しいデザイン" --width 1080 --height 1080 --background "#fffdf8"
pnpm exec layerctl document list
pnpm exec layerctl document show <DOCUMENT_ID>

# レイヤーの追加・編集
pnpm exec layerctl layer add <DOCUMENT_ID> text --text "こんにちは" --x 120 --y 120 --font-size 72
pnpm exec layerctl layer add <DOCUMENT_ID> rectangle --fill "#5b7cfa" --width 480 --height 240
pnpm exec layerctl layer add <DOCUMENT_ID> image --file ./photo.png
pnpm exec layerctl layer list <DOCUMENT_ID> --tree
pnpm exec layerctl layer set <DOCUMENT_ID> <LAYER_ID> --x 240 --opacity 0.8

# 並び順・整列・履歴
pnpm exec layerctl layer move <DOCUMENT_ID> <LAYER_ID> --front
pnpm exec layerctl layer align <DOCUMENT_ID> <LAYER_ID_1> <LAYER_ID_2> --mode horizontal-center --relative-to canvas
pnpm exec layerctl history undo <DOCUMENT_ID>
pnpm exec layerctl history redo <DOCUMENT_ID>

# 一括適用・リアルタイム監視
pnpm exec layerctl apply <DOCUMENT_ID> --file ./commands.json
cat commands.json | pnpm exec layerctl apply <DOCUMENT_ID> --file -
pnpm exec layerctl watch <DOCUMENT_ID> --jsonl

# 入出力
pnpm exec layerctl export <DOCUMENT_ID> --format json --output ./design.layerstudio.json
pnpm exec layerctl export <DOCUMENT_ID> --format svg --output ./design.svg
pnpm exec layerctl export <DOCUMENT_ID> --format png --scale 2 --output ./design@2x.png
pnpm exec layerctl import ./design.layerstudio.json
```

全コマンドは`--json`で機械可読出力にできます。変更系コマンドでは`--if-revision <REVISION>`を指定すると、対象revisionが一致する場合だけ更新されます。別URLへ接続する場合は`--server-url`または`CANVAS_SERVER_URL`を利用してください。

```bash
pnpm exec layerctl --json document list
pnpm exec layerctl --server-url http://127.0.0.1:4310 document list
```

## データ保存

既定では次の場所に保存されます。

- 文書・revision・履歴: `~/.layer-studio/studio.sqlite`
- 画像アセット: `~/.layer-studio/assets/`

画像はSHA-256で重複排除されます。PNG、JPEG、WebPを扱え、1ファイル25 MB以下、幅・高さ8192 px以下に制限されます。`layerctl serve --data-dir <PATH>`を使うと保存先を変更できます。

サーバーは`127.0.0.1:4310`だけで待ち受け、ブラウザからのOriginはlocalhost系に限定します。履歴は文書ごとに直近100件を保持します。

## 対応機能

- 単一アートボードと、テキスト・長方形・楕円・線・画像レイヤー
- 選択、複数選択、移動、リサイズ、回転、複製、削除、整列、前後移動
- レイヤー名、表示、ロック、不透明度、位置・寸法、色、文字属性の編集
- ズーム、パン、コピー＆ペースト、キーボード移動、Undo / Redo
- ブラウザとCLIで共通のrevision管理、atomic command batch、競合時のHTTP 409
- SQLiteへの自動保存、再起動後の履歴復元、WebSocket同期
- 可搬JSONプロジェクトの入出力、画像の読み込み、SVG / PNG（1x・2x）書き出し
- Light / Dark / System、透明度低減、モーション低減、折り畳みパネル

初版では、複数ページ、グループ、テンプレート、画像フィルター、PDF、動画・音声、AI生成、認証、クラウド保存、共同編集、完全なスマートフォン編集、Canva形式との互換性には対応していません。

## テストと検証

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
```

Playwrightのブラウザが未導入の場合は、初回のみ次を実行してください。

```bash
pnpm exec playwright install chromium
```

## API概要

ベースURLは`http://127.0.0.1:4310/api/v1`です。文書取得・更新の基本レスポンスは`{ revision, document }`です。

| Method | Path | 内容 |
| --- | --- | --- |
| `GET` / `POST` | `/documents` | 文書一覧の取得 / 文書作成 |
| `GET` | `/documents/:id` | 文書snapshotとrevisionの取得 |
| `POST` | `/documents/:id/commands` | `commandId`、`clientId`、`baseRevision`付きatomic batchの適用 |
| `POST` | `/documents/:id/history/undo` | 共通履歴を1件Undo |
| `POST` | `/documents/:id/history/redo` | 共通履歴を1件Redo |
| `WS` | `/documents/:id/events` | 初期`snapshot`と以後の`commit`通知 |
| `GET` / `POST` | `/assets` | 画像アセット一覧 / multipartアップロード |
| `GET` | `/assets/:id` | 画像アセット本体の取得 |
| `POST` | `/import` | 可搬JSONプロジェクトまたは画像のmultipart読み込み |
| `GET` | `/documents/:id/export?format=json\|svg\|png&scale=1\|2` | 文書の書き出し |

同じ`commandId`の再送は冪等に処理されます。`baseRevision`が現在値と異なる場合はHTTP 409と`currentRevision`を返します。
