import type { AssetRef, Layer, LayerType } from '@layer-studio/core';

export const LAYER_LABELS: Record<LayerType, string> = {
  text: 'テキスト',
  rectangle: '長方形',
  ellipse: '楕円',
  line: '線',
  image: '画像',
};

type LayerSeed = Partial<Omit<Layer, 'id' | 'type'>> & {
  id?: string;
  asset?: AssetRef;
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
        fill: '#162034',
        ...seed,
        id,
        type,
      } as Layer;
    case 'rectangle':
      return {
        ...common,
        fill: '#5d78ff',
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
        fill: '#ffb85c',
        stroke: '#d9892f',
        strokeWidth: 0,
        ...seed,
        id,
        type,
      } as Layer;
    case 'line':
      return {
        ...common,
        height: seed.height ?? 1,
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
  if (layer.type === 'rectangle' || layer.type === 'ellipse') return layer.fill;
  if (layer.type === 'line') return layer.stroke;
  return '#b7c5dc';
}
