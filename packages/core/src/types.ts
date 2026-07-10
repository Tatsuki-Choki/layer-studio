import { z } from 'zod';

export const uuidSchema = z.string().uuid();
export const colorSchema = z.string().min(1).max(128);
export const finiteNumberSchema = z.number().finite();
export const positiveDimensionSchema = finiteNumberSchema.min(1).max(32_768);

const layerBaseShape = {
  id: uuidSchema,
  name: z.string().trim().min(1).max(120),
  visible: z.boolean(),
  locked: z.boolean(),
  opacity: z.number().finite().min(0).max(1),
  x: finiteNumberSchema,
  y: finiteNumberSchema,
  width: positiveDimensionSchema,
  height: positiveDimensionSchema,
  rotation: finiteNumberSchema,
  /** Photoshop-style clipping mask: clip this layer to the first non-clipped layer below it. */
  clipToBelow: z.boolean().optional(),
};

/**
 * テキスト系プロパティの許容範囲。zod スキーマとUI（クランプ・スライダー範囲）の唯一のソース。
 * ここを変えればスキーマ検証とキャンバス操作のクランプが一緒に追従する。
 */
export const TEXT_LIMITS = {
  fontSize: { min: 6, max: 1_000 },
  letterSpacing: { min: -20, max: 100 },
  kerning: { min: -200, max: 400 },
  strokeWidth: { min: 0, max: 80 },
  effectBlur: { min: 0, max: 120 },
  effectOffset: { min: -120, max: 120 },
  maxStrokes: 5,
} as const;

export const textStrokeSchema = z.object({
  color: colorSchema,
  width: z.number().finite().min(TEXT_LIMITS.strokeWidth.min).max(TEXT_LIMITS.strokeWidth.max),
});

export const textGradientSchema = z.object({
  enabled: z.boolean(),
  angle: z.number().finite().min(-360).max(360),
  from: colorSchema,
  to: colorSchema,
});

export const textOuterGlowSchema = z.object({
  enabled: z.boolean(),
  color: colorSchema,
  blur: z.number().finite().min(TEXT_LIMITS.effectBlur.min).max(TEXT_LIMITS.effectBlur.max),
  opacity: z.number().min(0).max(1),
});

export const textDropShadowSchema = z.object({
  enabled: z.boolean(),
  color: colorSchema,
  offsetX: z.number().finite().min(TEXT_LIMITS.effectOffset.min).max(TEXT_LIMITS.effectOffset.max),
  offsetY: z.number().finite().min(TEXT_LIMITS.effectOffset.min).max(TEXT_LIMITS.effectOffset.max),
  blur: z.number().finite().min(TEXT_LIMITS.effectBlur.min).max(TEXT_LIMITS.effectBlur.max),
  opacity: z.number().min(0).max(1),
});

export const textLayerSchema = z.object({
  ...layerBaseShape,
  type: z.literal('text'),
  text: z.string().max(20_000),
  fontFamily: z.enum(['Noto Sans JP', 'Noto Serif JP']),
  fontSize: z.number().finite().min(TEXT_LIMITS.fontSize.min).max(TEXT_LIMITS.fontSize.max),
  fontWeight: z.number().int().min(100).max(900),
  lineHeight: z.number().finite().min(0.5).max(4),
  letterSpacing: z.number().finite().min(TEXT_LIMITS.letterSpacing.min).max(TEXT_LIMITS.letterSpacing.max),
  textAlign: z.enum(['left', 'center', 'right']),
  fill: colorSchema,
  /** 縦書き。vertical のとき行は右→左の列になる */
  writingMode: z.enum(['horizontal', 'vertical']).optional(),
  /** ペアカーニング。キー=文字間ギャップの左側文字の通し index（改行も1文字と数える）、値=px */
  kerning: z.record(z.string().regex(/^\d+$/), z.number().finite().min(TEXT_LIMITS.kerning.min).max(TEXT_LIMITS.kerning.max)).optional(),
  /** 文字単位のフォントサイズ上書き。キー=文字の通し index、値=px */
  charSizes: z.record(z.string().regex(/^\d+$/), z.number().finite().min(TEXT_LIMITS.fontSize.min).max(TEXT_LIMITS.fontSize.max)).optional(),
  /** 縦書き時の列の揃え基準 */
  verticalAlign: z.enum(['top', 'center', 'bottom']).optional(),
  /** Photoshop 風レイヤースタイル（いずれも任意） */
  strokes: z.array(textStrokeSchema).max(TEXT_LIMITS.maxStrokes).optional(),
  gradient: textGradientSchema.optional(),
  outerGlow: textOuterGlowSchema.optional(),
  dropShadow: textDropShadowSchema.optional(),
});

const shapeLayerBaseShape = {
  ...layerBaseShape,
  fill: colorSchema,
  stroke: colorSchema,
  strokeWidth: z.number().finite().min(0).max(200),
};

export const rectangleLayerSchema = z.object({
  ...shapeLayerBaseShape,
  type: z.literal('rectangle'),
  cornerRadius: z.number().finite().min(0).max(10_000),
});

export const ellipseLayerSchema = z.object({
  ...shapeLayerBaseShape,
  type: z.literal('ellipse'),
});

export const lineLayerSchema = z.object({
  ...layerBaseShape,
  // 線は水平・垂直も表現できるよう width/height に 0 を許す（共通の positiveDimensionSchema を上書き）
  width: finiteNumberSchema.min(0).max(32_768),
  height: finiteNumberSchema.min(0).max(32_768),
  type: z.literal('line'),
  stroke: colorSchema,
  strokeWidth: z.number().finite().min(1).max(200),
  /** true: (x, y+height)→(x+width, y) の右上がり。false/未指定: (x,y)→(x+width, y+height) の右下がり */
  flipY: z.boolean().optional(),
});

/** Lightroom 風のレタッチ値。すべて -100〜100、0 が無補正。 */
export const imageAdjustmentsSchema = z.object({
  brightness: z.number().finite().min(-100).max(100).optional(),
  contrast: z.number().finite().min(-100).max(100).optional(),
  saturation: z.number().finite().min(-100).max(100).optional(),
  temperature: z.number().finite().min(-100).max(100).optional(),
});

export const imageLayerSchema = z.object({
  ...layerBaseShape,
  type: z.literal('image'),
  assetId: uuidSchema,
  preserveAspectRatio: z.boolean(),
  adjustments: imageAdjustmentsSchema.optional(),
});

export const shapeKindSchema = z.enum(['triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'arrow']);

export const shapeLayerSchema = z.object({
  ...shapeLayerBaseShape,
  type: z.literal('shape'),
  shape: shapeKindSchema,
  /** 星の頂点数（star のみ） */
  pointCount: z.number().int().min(3).max(24).optional(),
  /** 星の内側半径比率（star のみ） */
  innerRatio: z.number().min(0.1).max(0.9).optional(),
});

export const layerSchema = z.discriminatedUnion('type', [
  textLayerSchema,
  rectangleLayerSchema,
  ellipseLayerSchema,
  lineLayerSchema,
  imageLayerSchema,
  shapeLayerSchema,
]);

export const assetRefSchema = z.object({
  id: uuidSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  width: z.number().int().positive().max(8_192),
  height: z.number().int().positive().max(8_192),
  size: z.number().int().positive().max(25 * 1024 * 1024),
  name: z.string().min(1).max(255),
});

export const pageSchema = z.object({
  id: uuidSchema,
  name: z.string().trim().min(1).max(120),
  canvas: z.object({
    width: positiveDimensionSchema,
    height: positiveDimensionSchema,
    background: colorSchema,
  }),
  layerOrder: z.array(uuidSchema),
  layers: z.record(uuidSchema, layerSchema),
});

const documentV2Schema = z.object({
  schemaVersion: z.literal(2),
  id: uuidSchema,
  name: z.string().trim().min(1).max(160),
  pages: z.array(pageSchema).min(1).max(200),
  assets: z.record(uuidSchema, assetRefSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

function migrateLegacyDocument(value: unknown): unknown {
  if (!value || typeof value !== 'object' || (value as { schemaVersion?: number }).schemaVersion !== 1) return value;
  const legacy = value as Record<string, unknown>;
  return {
    schemaVersion: 2,
    id: legacy.id,
    name: legacy.name,
    pages: [{ id: legacy.id, name: 'ページ 1', canvas: legacy.canvas, layerOrder: legacy.layerOrder, layers: legacy.layers }],
    assets: legacy.assets,
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
  };
}

export const documentSchema = z.preprocess(migrateLegacyDocument, documentV2Schema);

export type TextLayer = z.infer<typeof textLayerSchema>;
export type TextStroke = z.infer<typeof textStrokeSchema>;
export type TextGradient = z.infer<typeof textGradientSchema>;
export type TextOuterGlow = z.infer<typeof textOuterGlowSchema>;
export type TextDropShadow = z.infer<typeof textDropShadowSchema>;
export type RectangleLayer = z.infer<typeof rectangleLayerSchema>;
export type EllipseLayer = z.infer<typeof ellipseLayerSchema>;
export type LineLayer = z.infer<typeof lineLayerSchema>;
export type ImageLayer = z.infer<typeof imageLayerSchema>;
export type ImageAdjustments = z.infer<typeof imageAdjustmentsSchema>;
export type ShapeKind = z.infer<typeof shapeKindSchema>;
export type ShapeLayer = z.infer<typeof shapeLayerSchema>;
export type Layer = z.infer<typeof layerSchema>;
export type LayerType = Layer['type'];
export type AssetRef = z.infer<typeof assetRefSchema>;
export type DesignPage = z.infer<typeof pageSchema>;
export type DocumentV1 = z.infer<typeof documentSchema>;

export const projectBundleSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || (value as { version?: number }).version !== 1) return value;
  return { ...(value as Record<string, unknown>), version: 2 };
}, z.object({
  format: z.literal('layer-studio-project'),
  version: z.literal(2),
  document: documentSchema,
  assetData: z.record(uuidSchema, z.string()),
}));

export type ProjectBundleV1 = z.infer<typeof projectBundleSchema>;

export type DocumentEnvelope = {
  revision: number;
  document: DocumentV1;
};
