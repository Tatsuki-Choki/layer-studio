import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createLayer,
  commandBatchSchema,
  type AssetRef,
  type DocumentEnvelope,
  type EditorCommand,
  type Layer,
} from '../packages/core/src/index.ts';

const baseUrl = (process.env.LAYER_STUDIO_URL ?? 'http://127.0.0.1:4310').replace(/\/$/, '');
const apiRoot = `${baseUrl}/api/v1`;
const clientId = randomUUID();
const outputDir = resolve('output/mothers-day');

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiRoot}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...init?.headers,
    },
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return response.json() as Promise<T>;
}

async function uploadAsset(filePath: string): Promise<AssetRef> {
  const bytes = await readFile(filePath);
  const form = new FormData();
  form.append('file', new Blob([Uint8Array.from(bytes).buffer], { type: 'image/png' }), basename(filePath));
  const result = await request<{ asset: AssetRef }>('/assets', { method: 'POST', body: form });
  return result.asset;
}

function text(
  name: string,
  value: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fontSize: number,
  fill: string,
  options: Partial<Pick<Extract<Layer, { type: 'text' }>, 'fontFamily' | 'fontWeight' | 'lineHeight' | 'letterSpacing' | 'textAlign' | 'rotation'>> = {},
) {
  return createLayer('text', {
    name,
    text: value,
    x,
    y,
    width,
    height,
    fontSize,
    fill,
    fontFamily: options.fontFamily ?? 'Noto Sans JP',
    fontWeight: options.fontWeight ?? 700,
    lineHeight: options.lineHeight ?? 1.2,
    letterSpacing: options.letterSpacing ?? 0,
    textAlign: options.textAlign ?? 'left',
    rotation: options.rotation ?? 0,
  });
}

function rectangle(name: string, x: number, y: number, width: number, height: number, fill: string, cornerRadius = 0) {
  return createLayer('rectangle', {
    name, x, y, width, height, fill, cornerRadius, stroke: fill, strokeWidth: 0,
  });
}

function ellipse(name: string, x: number, y: number, width: number, height: number, fill: string) {
  return createLayer('ellipse', {
    name, x, y, width, height, fill, stroke: fill, strokeWidth: 0,
  });
}

function line(name: string, x: number, y: number, width: number, stroke: string, strokeWidth = 3) {
  return createLayer('line', { name, x, y, width, height: 1, stroke, strokeWidth });
}

type SlideSpec = {
  name: string;
  file: string;
  background: string;
  buildLayers: (asset: AssetRef) => Layer[];
};

const slides: SlideSpec[] = [
  {
    name: '母の日キャンペーン｜01 表紙',
    file: 'assets/mothers-day/01-cover-carnations.png',
    background: '#fff8f2',
    buildLayers: (asset) => [
      createLayer('image', { name: 'カーネーション写真', assetId: asset.id, x: 0, y: 0, width: 1080, height: 1080 }),
      rectangle('コピー背景', 0, 0, 615, 1080, 'rgba(255,248,242,0.93)'),
      text('ブランド名', 'FLEUR ÉTÉ', 72, 66, 430, 42, 24, '#93404A', { fontWeight: 800, letterSpacing: 5 }),
      line('ブランドライン', 72, 118, 128, '#C66A72', 3),
      text('英字見出し', "MOTHER'S DAY\nFLOWER FAIR", 72, 166, 470, 84, 22, '#7A655F', { fontWeight: 700, lineHeight: 1.35, letterSpacing: 3 }),
      text('メインコピー', 'ありがとうを、\n花に込めて。', 67, 284, 500, 250, 76, '#352728', { fontFamily: 'Noto Serif JP', fontWeight: 700, lineHeight: 1.3, letterSpacing: -2 }),
      text('商品説明', '母の日のカーネーション\nSPECIAL CAMPAIGN', 73, 552, 430, 80, 24, '#725C58', { fontWeight: 600, lineHeight: 1.45, letterSpacing: 1 }),
      ellipse('割引バッジ', 68, 684, 328, 328, '#B63E4D'),
      text('割引率', '20', 102, 714, 260, 160, 145, '#FFFFFF', { fontWeight: 800, textAlign: 'center', letterSpacing: -5 }),
      text('パーセント', '%', 256, 752, 95, 84, 74, '#FFFFFF', { fontWeight: 800, textAlign: 'center' }),
      text('OFF', 'OFF', 113, 870, 240, 72, 64, '#FFFFFF', { fontWeight: 800, textAlign: 'center', letterSpacing: 4 }),
      text('限定表示', '店頭・オンライン対象', 72, 1020, 470, 34, 18, '#7A655F', { fontWeight: 600, letterSpacing: 1 }),
    ],
  },
  {
    name: '母の日キャンペーン｜02 20%OFF',
    file: 'assets/mothers-day/02-carnation-detail.png',
    background: '#fce9dd',
    buildLayers: (asset) => [
      createLayer('image', { name: 'カーネーション写真', assetId: asset.id, x: 0, y: 0, width: 1080, height: 1080 }),
      rectangle('情報カード', 486, 70, 520, 940, 'rgba(255,251,246,0.94)', 42),
      rectangle('カードアクセント', 486, 70, 18, 940, '#C95A63', 9),
      text('ページ番号', '02 / 03', 552, 120, 370, 36, 17, '#A66B68', { fontWeight: 700, letterSpacing: 3 }),
      text('英字見出し', "MOTHER'S DAY FAIR", 552, 178, 390, 45, 20, '#7D655E', { fontWeight: 800, letterSpacing: 3 }),
      text('見出し', 'カーネーションが\n今だけ', 548, 264, 410, 176, 54, '#392A2B', { fontFamily: 'Noto Serif JP', fontWeight: 700, lineHeight: 1.38, letterSpacing: -1 }),
      text('割引コピー', '20% OFF', 543, 458, 420, 116, 86, '#B63E4D', { fontWeight: 800, letterSpacing: -3 }),
      line('区切り線', 552, 598, 360, '#D9B6AA', 2),
      text('説明文', 'やさしいピンクから、\n深みのある赤まで。\n大切なお母さんに似合う\n一輪を見つけてください。', 552, 644, 380, 210, 27, '#5E4B47', { fontWeight: 500, lineHeight: 1.65 }),
      rectangle('数量限定ラベル', 552, 874, 220, 58, '#4F7162', 29),
      text('数量限定', '数量限定', 574, 890, 176, 30, 18, '#FFFFFF', { fontWeight: 700, textAlign: 'center', letterSpacing: 2 }),
      text('注記', '※一部商品を除く\n※在庫がなくなり次第終了', 552, 954, 380, 46, 14, '#8C7771', { fontWeight: 500, lineHeight: 1.45 }),
    ],
  },
  {
    name: '母の日キャンペーン｜03 ONLINE',
    file: 'assets/mothers-day/03-online-gift-box.png',
    background: '#eef1e6',
    buildLayers: (asset) => [
      createLayer('image', { name: 'オンラインギフト写真', assetId: asset.id, x: 0, y: 0, width: 1080, height: 1080 }),
      rectangle('オンライン情報カード', 500, 78, 510, 900, 'rgba(255,253,247,0.94)', 42),
      text('ページ番号', '03 / 03', 560, 128, 370, 34, 17, '#668073', { fontWeight: 700, letterSpacing: 3 }),
      text('英字見出し', 'ONLINE SHOP', 560, 186, 360, 40, 21, '#4F7162', { fontWeight: 800, letterSpacing: 4 }),
      text('メイン見出し', 'オンラインでも\n母の日を\n贈れます。', 555, 276, 400, 260, 54, '#352C2A', { fontFamily: 'Noto Serif JP', fontWeight: 700, lineHeight: 1.38, letterSpacing: -1 }),
      line('区切り線', 560, 565, 360, '#B9C8BD', 2),
      text('条件見出し', 'オンラインショップで', 560, 612, 380, 38, 19, '#6B645F', { fontWeight: 600 }),
      text('金額', '¥5,000', 550, 664, 360, 100, 76, '#B63E4D', { fontWeight: 800, letterSpacing: -3 }),
      text('条件', '以上のご購入で\n20% OFF 対象', 560, 774, 370, 84, 28, '#4B3E3A', { fontWeight: 700, lineHeight: 1.45 }),
      rectangle('ショップボタン', 560, 884, 320, 72, '#4F7162', 36),
      text('ショップボタン文字', 'SHOP NOW  →', 586, 904, 270, 34, 19, '#FFFFFF', { fontWeight: 800, textAlign: 'center', letterSpacing: 2 }),
      text('注記', 'ご自宅から、心を込めて。\n※対象商品・配送条件はショップでご確認ください', 560, 982, 420, 50, 13, '#847A73', { fontWeight: 500, lineHeight: 1.45 }),
    ],
  },
];

async function createSlide(spec: SlideSpec, index: number) {
  const listed = await request<{ documents: DocumentEnvelope[] }>('/documents');
  const completed = listed.documents.find(({ document }) => document.name === spec.name && document.pages[0]!.layerOrder.length > 0);
  if (completed) return exportSlide(completed, index);
  const asset = await uploadAsset(resolve(spec.file));
  const reusable = listed.documents.find(({ document, revision }) => document.name === spec.name && revision === 0 && document.pages[0]!.layerOrder.length === 0);
  const envelope = reusable ?? await request<DocumentEnvelope>('/documents', {
      method: 'POST',
      body: JSON.stringify({ name: spec.name, width: 1080, height: 1080, background: spec.background }),
    });
  const layers = spec.buildLayers(asset);
  const commands: EditorCommand[] = [
    { type: 'asset.attach', asset },
    ...layers.map((layer) => ({ type: 'layer.create' as const, layer })),
  ];
  const batch = commandBatchSchema.parse({ commandId: randomUUID(), clientId, baseRevision: envelope.revision, commands });
  const result = await request<DocumentEnvelope>(`/documents/${envelope.document.id}/commands`, {
    method: 'POST',
    body: JSON.stringify(batch),
  });

  return exportSlide(result, index);
}

async function exportSlide(result: DocumentEnvelope, index: number) {
  const png = await fetch(`${apiRoot}/documents/${result.document.id}/export?format=png&scale=1`);
  if (!png.ok) throw new Error(`PNG export failed: ${png.status}`);
  const outputPath = resolve(outputDir, `slide-${String(index + 1).padStart(2, '0')}.png`);
  await writeFile(outputPath, Buffer.from(await png.arrayBuffer()));
  return { id: result.document.id, name: result.document.name, revision: result.revision, outputPath };
}

await mkdir(outputDir, { recursive: true });
const results = [];
for (const [index, slide] of slides.entries()) results.push(await createSlide(slide, index));
process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
