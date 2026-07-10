import type { AssetRef, Layer, LayerType, ShapeKind, TextLayer } from '@layer-studio/core';

export { LAYER_LABELS } from '@layer-studio/core';
import { LAYER_LABELS } from '@layer-studio/core';

/** ストア初期値と doc⇔CSS 座標変換（E2Eテスト含む）の唯一のソース */
export const DEFAULT_ZOOM = 0.72;

/** Web で新規作成するレイヤーの既定色（E2Eテストの期待色もここを参照する） */
export const DEFAULT_LAYER_FILLS = {
  text: '#162034',
  rectangle: '#5d78ff',
  ellipse: '#ffb85c',
  shape: '#5d78ff',
} as const;

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  triangle: '三角形',
  diamond: 'ひし形',
  pentagon: '五角形',
  hexagon: '六角形',
  star: '星',
  arrow: '矢印',
};

export const FONT_LABELS: Record<TextLayer['fontFamily'], string> = {
  'Noto Sans JP': 'ゴシック体',
  'Noto Serif JP': '明朝体',
};

/**
 * 保存値(スキーマの fontFamily)を実際に描画へ渡す CSS font-family 値へマップする。
 * ローカル同梱の可変フォント(*.Variable) → 同名フォールバック → 総称体の順。
 */
const CANVAS_FONT_STACKS: Record<TextLayer['fontFamily'], string> = {
  'Noto Sans JP': '"Noto Sans JP Variable", "Noto Sans JP", sans-serif',
  'Noto Serif JP': '"Noto Serif JP Variable", "Noto Serif JP", serif',
};

export function canvasFontFamily(fontFamily: TextLayer['fontFamily']): string {
  return CANVAS_FONT_STACKS[fontFamily] ?? fontFamily;
}

/** ツールごとの既定サイズ。ドラッグせずクリックだけした場合、この大きさをクリック位置中心に配置する。 */
export function defaultLayerSize(type: Exclude<LayerType, 'image'>, shape?: ShapeKind): { width: number; height: number } {
  switch (type) {
    case 'text': return { width: 360, height: 180 };
    case 'rectangle': return { width: 360, height: 180 };
    case 'ellipse': return { width: 240, height: 240 };
    case 'line': return { width: 200, height: 0 };
    case 'shape': return shape === 'arrow' ? { width: 240, height: 130 } : { width: 200, height: 200 };
  }
}

type LayerSeed = Partial<Omit<Layer, 'id' | 'type'>> & {
  id?: string;
  asset?: AssetRef;
  shape?: ShapeKind | undefined;
  flipY?: boolean | undefined;
};

export function makeLayer(type: LayerType, seed: LayerSeed = {}): Layer {
  const id = seed.id ?? crypto.randomUUID();
  const common = {
    id,
    name: seed.name ?? LAYER_LABELS[type],
    visible: seed.visible ?? true,
    locked: seed.locked ?? false,
    opacity: seed.opacity ?? 1,
    x: seed.x ?? 120,
    y: seed.y ?? 120,
    width: seed.width ?? 360,
    height: seed.height ?? 180,
    rotation: seed.rotation ?? 0,
  };

  switch (type) {
    case 'text':
      return {
        ...common,
        text: '美しいアイデアを、ここから。',
        fontFamily: 'Noto Sans JP',
        fontSize: 58,
        fontWeight: 700,
        lineHeight: 1.25,
        letterSpacing: 0,
        textAlign: 'left',
        fill: DEFAULT_LAYER_FILLS.text,
        ...seed,
        id,
        type,
      } as Layer;
    case 'rectangle':
      return {
        ...common,
        fill: DEFAULT_LAYER_FILLS.rectangle,
        stroke: '#4d63d8',
        strokeWidth: 0,
        cornerRadius: 36,
        ...seed,
        id,
        type,
      } as Layer;
    case 'ellipse':
      return {
        ...common,
        width: seed.width ?? 240,
        height: seed.height ?? 240,
        fill: DEFAULT_LAYER_FILLS.ellipse,
        stroke: '#d9892f',
        strokeWidth: 0,
        ...seed,
        id,
        type,
      } as Layer;
    case 'line':
      return {
        ...common,
        height: seed.height ?? 0,
        stroke: '#162034',
        strokeWidth: 8,
        ...seed,
        id,
        type,
      } as Layer;
    case 'image': {
      if (!seed.asset) throw new Error('画像アセットがありません');
      return {
        ...common,
        name: seed.name ?? seed.asset.name,
        width: seed.width ?? Math.min(seed.asset.width, 640),
        height: seed.height ?? Math.min(seed.asset.height, 640),
        assetId: seed.asset.id,
        preserveAspectRatio: true,
        ...seed,
        id,
        type,
      } as Layer;
    }
    case 'shape':
      return {
        ...common,
        shape: seed.shape ?? 'triangle',
        fill: DEFAULT_LAYER_FILLS.shape,
        stroke: '#4d63d8',
        strokeWidth: 0,
        ...seed,
        id,
        type,
      } as Layer;
  }
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function readableDate(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat('ja-JP', sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric' }).format(date);
}

export function layerColor(layer: Layer) {
  if (layer.type === 'text') return layer.fill;
  if (layer.type === 'rectangle' || layer.type === 'ellipse' || layer.type === 'shape') return layer.fill;
  if (layer.type === 'line') return layer.stroke;
  return '#b7c5dc';
}
