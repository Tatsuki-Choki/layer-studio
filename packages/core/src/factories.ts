import type { DocumentV1, Layer, LayerType } from './types.js';

const randomUUID = () => globalThis.crypto.randomUUID();

export const DEFAULT_CANVAS_BACKGROUND = '#fffdf8';

/** レイヤー種別の日本語表示名（新規レイヤーの既定名・UIラベル共用） */
export const LAYER_LABELS: Record<LayerType, string> = {
  text: 'テキスト',
  rectangle: '長方形',
  ellipse: '楕円',
  line: '線',
  path: 'パス',
  image: '画像',
  shape: '図形',
};

type CreateDocumentOptions = {
  id?: string;
  name?: string;
  width?: number;
  height?: number;
  background?: string;
  now?: string;
};

export function createDocument(options: CreateDocumentOptions = {}): DocumentV1 {
  const now = options.now ?? new Date().toISOString();
  return {
    schemaVersion: 3,
    id: options.id ?? randomUUID(),
    name: options.name ?? '無題のデザイン',
    pages: [{
      id: randomUUID(),
      name: 'ページ 1',
      canvas: {
        width: options.width ?? 1080,
        height: options.height ?? 1080,
        background: options.background ?? DEFAULT_CANVAS_BACKGROUND,
      },
      layerOrder: [],
      layers: {},
    }],
    assets: {},
    createdAt: now,
    updatedAt: now,
  };
}

type LayerByType<T extends LayerType> = Extract<Layer, { type: T }>;
type CreateLayerOptions<T extends LayerType> = Partial<Omit<LayerByType<T>, 'id' | 'type'>> & { id?: string; name?: string };

export function createLayer<T extends LayerType>(type: T, options: CreateLayerOptions<T> = {}): LayerByType<T> {
  const id = options.id ?? randomUUID();
  const common = {
    id,
    name: options.name ?? LAYER_LABELS[type],
    visible: options.visible ?? true,
    locked: options.locked ?? false,
    opacity: options.opacity ?? 1,
    x: options.x ?? 120,
    y: options.y ?? 120,
    width: options.width ?? 360,
    height: options.height ?? 180,
    rotation: options.rotation ?? 0,
  };

  switch (type) {
    case 'text':
      return {
        ...common,
        text: 'テキストを入力',
        fontFamily: 'Noto Sans JP',
        fontSize: 64,
        fontWeight: 700,
        lineHeight: 1.25,
        letterSpacing: 0,
        textAlign: 'left',
        fill: '#17181a',
        ...options,
        id,
        type,
      } as LayerByType<T>;
    case 'rectangle':
      return {
        ...common,
        fill: '#5b7cfa',
        stroke: '#4b63c8',
        strokeWidth: 0,
        cornerRadius: 32,
        ...options,
        id,
        type,
      } as LayerByType<T>;
    case 'ellipse':
      return {
        ...common,
        fill: '#ffb35c',
        stroke: '#cf8130',
        strokeWidth: 0,
        ...options,
        id,
        type,
      } as LayerByType<T>;
    case 'line':
      return {
        ...common,
        height: options.height ?? 1,
        stroke: '#17181a',
        strokeWidth: 8,
        ...options,
        id,
        type,
      } as LayerByType<T>;
    case 'path':
      return {
        ...common,
        width: options.width ?? 100,
        height: options.height ?? 100,
        path: [['M', 0, 0], ['L', 100, 100]],
        pathBounds: { x: 0, y: 0, width: 100, height: 100 },
        fill: null,
        stroke: '#17181a',
        strokeWidth: 8,
        strokeLineCap: 'round',
        strokeLineJoin: 'round',
        fillRule: 'nonzero',
        ...options,
        id,
        type,
      } as LayerByType<T>;
    case 'image':
      if (!('assetId' in options) || typeof options.assetId !== 'string') {
        throw new Error('assetId is required for image layers');
      }
      return {
        ...common,
        preserveAspectRatio: true,
        ...options,
        id,
        type,
        assetId: options.assetId,
      } as LayerByType<T>;
    case 'shape':
      if (!('shape' in options) || typeof options.shape !== 'string') {
        throw new Error('shape is required for shape layers');
      }
      return {
        ...common,
        fill: '#5b7cfa',
        stroke: '#4b63c8',
        strokeWidth: 0,
        ...options,
        id,
        type,
        shape: options.shape,
      } as LayerByType<T>;
  }
}
