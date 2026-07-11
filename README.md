# Layer Studio

Layer Studioは、macOS 26を意識したLiquid Glass調UIの**ローカル専用ブラウザデザインエディタ**です。ブラウザと`layerctl` CLIが同じFastify APIと`DocumentV1`スキーマを共有し、CLIからの変更もWebSocket経由でブラウザに即時反映されます。データはすべてローカル（SQLite＋ファイル）に保存され、外部サービスへの送信は一切ありません。

## リポジトリ構成（モノレポ / pnpm workspace）

```
editor-app/
├── apps/
│   ├── web/        # React 19 + Vite + fabric.js のエディタUI（zustandでステート管理）
│   │   ├── src/components/CanvasStage.tsx   # fabricキャンバス本体（描画・選択・クリップ・フィルタ）
│   │   ├── src/components/EditorScreen.tsx  # ツールバー・インスペクタ・レイヤーパネル
│   │   ├── src/store/editor-store.ts        # zustandストア（コマンド送信・undo/redo・選択）
│   │   ├── src/lib/eyedropper.ts            # スポイト（EyeDropper API＋キャンバスサンプリング）
│   │   └── tests/                           # Playwright E2E（ピクセル単位の視覚検証を含む）
│   ├── server/     # Fastify APIサーバー（SQLite永続化・アセット管理・書き出し）
│   └── cli/        # layerctl CLI（サーバーAPIのクライアント）
├── packages/
│   ├── core/       # 共有ドメイン層: zodスキーマ・コマンド適用・ファクトリ・図形/色計算
│   │   ├── types.ts     # DocumentV1 / Layer / ImageAdjustments 等の全スキーマ
│   │   ├── commands.ts  # atomic command batch の適用と不変条件検証
│   │   ├── color.ts     # レタッチ用カラーマトリクス（キャンバスと書き出しで共有）
│   │   ├── geometry.ts  # 多角形図形の点列計算
│   │   ├── groups.ts    # グループ選択・展開の共通計算
│   │   └── image.ts     # クロップと焦点位置の共通計算
│   └── renderer/   # DocumentV1 → SVG レンダラー（書き出し用。クリップ/マスク/フィルタ対応）
└── scripts/        # サンプルデザイン生成などの補助スクリプト
```

**アーキテクチャの要点**: すべての編集は「コマンド」（`layer.create` / `layer.patch` / `layer.reorder` など）として`POST /documents/:id/commands`に送られ、`packages/core`が検証・適用します。ブラウザ・CLI・サーバーが同じcoreを使うため、どこから編集しても結果は同一です。楽観的排他はrevision番号（不一致ならHTTP 409）で行います。

## 必要環境

- Node.js 22
- pnpm 10.13.1（`packageManager`で固定。`corepack enable`推奨）
- 最新ブラウザ（Chrome / Edge / Safari / Firefox）

## セットアップと起動

```bash
corepack enable
pnpm install

# 開発（APIサーバー + Vite を同時起動）
pnpm dev
#   Web UI:            http://127.0.0.1:5173
#   API / WebSocket:   http://127.0.0.1:4310

# 本番相当（ビルドしてサーバー1本で配信）
pnpm build
pnpm start   # http://127.0.0.1:4310 でUIとAPIの両方

# CLIから起動してブラウザを開く
pnpm exec layerctl serve --open
pnpm exec layerctl serve --open --data-dir ./layer-studio-data
```

## 機能一覧

### レイヤーと編集
- レイヤー種別: **テキスト**（横書き/縦書き・カーニング・部分書式）、**長方形**（角丸）、**楕円**、**線**、**自由パス**、**多角形図形**（三角形・ひし形・五角形・六角形・星・矢印）、**画像**
- 選択・複数選択・移動・リサイズ・回転・複製・削除・整列・前後移動・ロック・表示切替・**グループ化/解除**
- ブラシツールで自由パスを作成し、線色・線幅・端点・角・塗りを後から編集可能
- **Shift＋ドラッグ**で正方形/正円として作成、**Shift＋コーナードラッグ**で縦横比を維持してリサイズ（線はShiftで45°スナップ）
- 既存レイヤー（全面背景など）の上でも描画ツールでそのまま図形を作成可能
- 複数ページ（追加・複製・並べ替え・削除）、Undo / Redo、コピー＆ペースト（画像のクリップボード貼り付け対応）

### 色
- すべてのカラー入力に**スポイト**を搭載。Chrome/EdgeではEyeDropper APIで画面全体から、Safari/Firefoxではキャンバスのピクセルから色を取得

### テキストのレイヤースタイル（Photoshop風）
- 多重境界線（最大5本）、グラデーション、光彩（外側）、ドロップシャドウ
- 選択文字だけの色・太さ・サイズ変更、任意のローカルCSSフォントファミリー指定

### 共通レイヤーエフェクト
- 全レイヤーで描画モード（multiply / screen / overlay など）とドロップシャドウを利用可能
- エフェクトはレイヤー全体を一度だけ合成し、キャンバスとPNG/SVG書き出しで同じ見た目を維持

### クリッピングマスク（Photoshop準拠）
- レイヤーの`clipToBelow`をONにすると、**下にある最も近い非クリップレイヤー**の形で切り抜かれる
- ベースの形の解釈: 図形・テキストはその形そのもの、**画像は不透明ピクセル（アルファ）の形**（「被写体を切り抜き」後の画像なら被写体のシルエットで抜ける）、線のみバウンディングボックス近似
- 連続する複数レイヤーは同じベースにクリップされる。編集キャンバスと書き出しで同一の結果になる

### 画像
- アップロード（PNG/JPEG/WebP、25MB・8192px以下、SHA-256で重複排除）、アセットライブラリからの再配置
- 非破壊のcoverクロップ（焦点X/Y・ズーム）と、透過輪郭に沿うステッカー縁取り
- **被写体切り抜き**（背景除去）
- **Lightroom風レタッチ**: 明るさ・コントラスト・彩度・色温度（各-100〜+100）。1枚のカラーマトリクスに合成し、キャンバス（fabric ColorMatrix）と書き出し（SVG `feColorMatrix`、sRGB補間）に同じ行列を適用するためWYSIWYG

### 書き出し / 読み込み
- PNG（1x/2x）・SVG・可搬JSONプロジェクト（画像を内包、読み込みで完全復元）

### UI
- Light / Dark / System テーマ、透明度低減、ズーム（ピンチ・ショートカット）、パン（Hand/Space）、Canva互換ショートカット

## データ保存（すべてローカル）

| 場所 | 内容 |
| --- | --- |
| `~/.layer-studio/studio.sqlite` | 文書・revision・履歴（文書ごとに直近100件） |
| `~/.layer-studio/assets/` | 画像アセットの実ファイル |

- 保存先は環境変数`LAYER_STUDIO_DATA_DIR`または`layerctl serve --data-dir <PATH>`で変更可能
- **デザインデータはリポジトリに含まれません**。クローンして起動すると空の状態から始まります。移行は「JSON書き出し→読み込み」または`~/.layer-studio/`のコピーで行えます
- サーバーは`127.0.0.1:4310`のみで待ち受け、Originはlocalhost系に限定

## CLI（layerctl）

`<DOCUMENT_ID>` / `<LAYER_ID>`は作成・一覧で得られるUUIDに置き換えてください。

```bash
# 文書
pnpm exec layerctl document create --name "新しいデザイン" --width 1080 --height 1080 --background "#fffdf8"
pnpm exec layerctl document list
pnpm exec layerctl document show <DOCUMENT_ID>

# レイヤー
pnpm exec layerctl layer add <DOCUMENT_ID> text --text "こんにちは" --x 120 --y 120 --font-size 72
pnpm exec layerctl layer add <DOCUMENT_ID> rectangle --fill "#5b7cfa" --width 480 --height 240
pnpm exec layerctl layer add <DOCUMENT_ID> image --file ./photo.png
pnpm exec layerctl layer list <DOCUMENT_ID> --tree
pnpm exec layerctl layer set <DOCUMENT_ID> <LAYER_ID> --x 240 --opacity 0.8
pnpm exec layerctl layer move <DOCUMENT_ID> <LAYER_ID> --front
pnpm exec layerctl layer align <DOCUMENT_ID> <LAYER_ID_1> <LAYER_ID_2> --mode horizontal-center --relative-to canvas

# 履歴・一括適用・監視
pnpm exec layerctl history undo <DOCUMENT_ID>
pnpm exec layerctl history redo <DOCUMENT_ID>
pnpm exec layerctl apply <DOCUMENT_ID> --file ./commands.json   # atomic batch（- で標準入力）
pnpm exec layerctl watch <DOCUMENT_ID> --jsonl                  # リアルタイム変更監視

# 入出力
pnpm exec layerctl export <DOCUMENT_ID> --format json --output ./design.layerstudio.json
pnpm exec layerctl export <DOCUMENT_ID> --format svg --output ./design.svg
pnpm exec layerctl export <DOCUMENT_ID> --format png --scale 2 --output ./design@2x.png
pnpm exec layerctl import ./design.layerstudio.json
```

- 全コマンドで`--json`（機械可読出力）が使用可能
- 変更系は`--if-revision <REVISION>`でrevision一致時のみ適用
- 接続先変更は`--server-url`または環境変数`CANVAS_SERVER_URL`

## API概要

ベースURL: `http://127.0.0.1:4310/api/v1`。文書系レスポンスの基本形は`{ revision, document }`。

| Method | Path | 内容 |
| --- | --- | --- |
| `GET` / `POST` | `/documents` | 文書一覧 / 文書作成 |
| `GET` | `/documents/:id` | 文書snapshotとrevision |
| `POST` | `/documents/:id/commands` | `commandId`・`clientId`・`baseRevision`付きatomic batch適用 |
| `POST` | `/documents/:id/history/undo` `/redo` | 履歴の取り消し / やり直し |
| `WS` | `/documents/:id/events` | 初期`snapshot`と以後の`commit`通知 |
| `GET` / `POST` | `/assets` | アセット一覧 / multipartアップロード |
| `GET` | `/assets/:id` | アセット本体 |
| `POST` | `/assets/:id/cutout` | 被写体切り抜き（背景除去した新アセットを返す） |
| `POST` | `/import` | 可搬JSONまたは画像のmultipart読み込み |
| `GET` | `/documents/:id/export?format=json\|svg\|png&scale=1\|2&pageId=<ID>` | 書き出し |

同一`commandId`の再送は冪等。`baseRevision`不一致はHTTP 409と`currentRevision`を返します。

## テストと検証

```bash
pnpm typecheck   # 全パッケージの型検査
pnpm test        # 単体テスト（core / renderer / server / web）
pnpm build       # 全ビルド（E2Eの前に必要: web dist と CLI dist を使うため）
pnpm test:e2e    # Playwright E2E（apps/web/tests/）
```

- E2Eは実行ごとに一意な一時データディレクトリと専用ポートを使い、ユーザーのデータや起動中の開発サーバーには触れません
- `apps/web/tests/canvas-visual.spec.ts`はレンダリング済みキャンバスと書き出しPNGの**実ピクセル色**を検証する視覚テストです（クリッピングマスク・レタッチ・スポイト・Shift操作をカバー）
- Playwrightブラウザ未導入の場合は初回のみ: `pnpm exec playwright install chromium`

## 既知の制限

- テンプレート、PDF書き出し、動画・音声、AI生成、認証、クラウド保存、共同編集、スマートフォン向け完全対応、Canva形式互換は未対応
- ローカルフォントはプロジェクトへ埋め込まれないため、別環境では同じフォントのインストールが必要
- レタッチは線形カラーマトリクスの範囲（ハイライト/シャドウ等のトーンカーブ系非線形調整は未対応）
- 線レイヤーをクリッピングマスクのベースにした場合はバウンディングボックス近似
