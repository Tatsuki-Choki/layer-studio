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
  /** 同じUUIDを持つレイヤーを、平坦な座標を保ったまま一括選択・変形する。 */
  groupId: uuidSchema.optional(),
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

export const gradientStopSchema = z.object({
  /** 0..1 の位置 */
  offset: z.number().min(0).max(1),
  color: colorSchema,
  /** 省略時 1。SVG の stop-opacity に対応 */
  opacity: z.number().min(0).max(1).optional(),
});

const textGradientShapeSchema = z.object({
  enabled: z.boolean(),
  angle: z.number().finite().min(-360).max(360),
  /** 2〜最大32ストップ。offset昇順推奨（未強制）。 */
  stops: z.array(gradientStopSchema).min(2).max(32),
});

/** 旧 `{ enabled, angle, from, to }` 形式（2色固定）を、読み込み時に `stops` へ変換する。保存形式は新形式に一本化。 */
function migrateLegacyGradient(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if ('stops' in record) return value;
  if (!('from' in record) || !('to' in record)) return value;
  const { from, to, ...rest } = record;
  return {
    ...rest,
    stops: [
      { offset: 0, color: from },
      { offset: 1, color: to },
    ],
  };
}

export const textGradientSchema = z.preprocess(migrateLegacyGradient, textGradientShapeSchema);

export const textOuterGlowSchema = z.object({
  enabled: z.boolean(),
  color: colorSchema,
  blur: z.number().finite().min(TEXT_LIMITS.effectBlur.min).max(TEXT_LIMITS.effectBlur.max),
  opacity: z.number().min(0).max(1),
});

/** 文字単位の上書き書式。キーは改行を含む通し文字 index。 */
export const textCharStyleSchema = z.object({
  fill: colorSchema.optional(),
  fontWeight: z.number().int().min(100).max(900).optional(),
});

/** 全レイヤー共通の描画モード。未指定は normal と同じ扱い。 */
export const blendModeSchema = z.enum(['normal', 'multiply', 'screen', 'overlay']);

/** 全レイヤー共通のドロップシャドウ。旧テキストレイヤーの保存形式をそのまま共通化する。 */
export const layerDropShadowSchema = z.object({
  enabled: z.boolean(),
  color: colorSchema,
  offsetX: z.number().finite().min(TEXT_LIMITS.effectOffset.min).max(TEXT_LIMITS.effectOffset.max),
  offsetY: z.number().finite().min(TEXT_LIMITS.effectOffset.min).max(TEXT_LIMITS.effectOffset.max),
  blur: z.number().finite().min(TEXT_LIMITS.effectBlur.min).max(TEXT_LIMITS.effectBlur.max),
  opacity: z.number().min(0).max(1),
});

/** @deprecated layerDropShadowSchema を使用。既存の import 互換のため残す。 */
export const textDropShadowSchema = layerDropShadowSchema;

const layerEffectsShape = {
  /** 未指定は normal。既存データとの後方互換を保つため optional。 */
  blendMode: blendModeSchema.optional(),
  /** 旧テキストレイヤーと同一形式の共通シャドウ。 */
  dropShadow: layerDropShadowSchema.optional(),
};

export const textLayerSchema = z.object({
  ...layerBaseShape,
  ...layerEffectsShape,
  type: z.literal('text'),
  text: z.string().max(20_000),
  /** CSS font-family名。組み込みフォント以外に端末へ導入済みの書体も指定できる。 */
  fontFamily: z.string().trim().min(1).max(120),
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
  /** 文字単位の色・太さ上書き。キー=文字の通し index（改行も1文字と数える） */
  charStyles: z.record(z.string().regex(/^\d+$/), textCharStyleSchema).optional(),
  /** 縦書き時の列の揃え基準 */
  verticalAlign: z.enum(['top', 'center', 'bottom']).optional(),
  /** Photoshop 風レイヤースタイル（いずれも任意） */
  strokes: z.array(textStrokeSchema).max(TEXT_LIMITS.maxStrokes).optional(),
  gradient: textGradientSchema.optional(),
  outerGlow: textOuterGlowSchema.optional(),
});

const shapeLayerBaseShape = {
  ...layerBaseShape,
  ...layerEffectsShape,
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
  ...layerEffectsShape,
  // 線は水平・垂直も表現できるよう width/height に 0 を許す（共通の positiveDimensionSchema を上書き）
  width: finiteNumberSchema.min(0).max(32_768),
  height: finiteNumberSchema.min(0).max(32_768),
  type: z.literal('line'),
  stroke: colorSchema,
  strokeWidth: z.number().finite().min(1).max(200),
  /** true: (x, y+height)→(x+width, y) の右上がり。false/未指定: (x,y)→(x+width, y+height) の右下がり */
  flipY: z.boolean().optional(),
});

const pathCoordinateSchema = finiteNumberSchema.min(-1_000_000).max(1_000_000);
export const pathCommandSchema = z.union([
  z.tuple([z.literal('M'), pathCoordinateSchema, pathCoordinateSchema]),
  z.tuple([z.literal('L'), pathCoordinateSchema, pathCoordinateSchema]),
  z.tuple([z.literal('Q'), pathCoordinateSchema, pathCoordinateSchema, pathCoordinateSchema, pathCoordinateSchema]),
  z.tuple([
    z.literal('C'),
    pathCoordinateSchema,
    pathCoordinateSchema,
    pathCoordinateSchema,
    pathCoordinateSchema,
    pathCoordinateSchema,
    pathCoordinateSchema,
  ]),
  z.tuple([z.literal('Z')]),
]);

type PathCommandInput = z.input<typeof pathCommandSchema>;

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const inverse = 1 - t;
  return inverse ** 3 * p0 + 3 * inverse ** 2 * t * p1 + 3 * inverse * t ** 2 * p2 + t ** 3 * p3;
}

/** FabricのpathOffsetと同じ座標枠になる、線幅を含まないBezier境界。CanvasとSVGで共有する。 */
export function pathGeometryBounds(path: readonly PathCommandInput[]): { x: number; y: number; width: number; height: number } | undefined {
  let current: { x: number; y: number } | undefined;
  let subpathStart: { x: number; y: number } | undefined;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const include = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  const cubicExtrema = (p0: number, p1: number, p2: number, p3: number) => {
    const a = -p0 + 3 * p1 - 3 * p2 + p3;
    const b = 2 * (p0 - 2 * p1 + p2);
    const c = p1 - p0;
    if (Math.abs(a) < 1e-12) return Math.abs(b) < 1e-12 ? [] : [-c / b];
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) return [];
    const root = Math.sqrt(discriminant);
    return [(-b + root) / (2 * a), (-b - root) / (2 * a)];
  };

  for (const command of path) {
    if (command[0] === 'M') {
      current = { x: command[1], y: command[2] };
      subpathStart = { ...current };
      continue;
    }
    if (!current) return undefined;
    if (command[0] === 'L') {
      if (subpathStart) include(subpathStart.x, subpathStart.y);
      include(command[1], command[2]);
      current = { x: command[1], y: command[2] };
    } else if (command[0] === 'Q') {
      const start = current;
      const end = { x: command[3], y: command[4] };
      include(start.x, start.y);
      include(end.x, end.y);
      // Fabric 6はQの境界計算で制御点を2個のcubic controlとして扱う。
      // 描画自体はquadraticだが、同じpathOffsetを使わないとCanvas/SVGの位置がずれる。
      const candidates = new Set([
        ...cubicExtrema(start.x, command[1], command[1], end.x),
        ...cubicExtrema(start.y, command[2], command[2], end.y),
      ].filter((value) => value > 0 && value < 1));
      candidates.forEach((t) => include(
        cubicAt(start.x, command[1], command[1], end.x, t),
        cubicAt(start.y, command[2], command[2], end.y, t),
      ));
      current = end;
    } else if (command[0] === 'C') {
      const start = current;
      const end = { x: command[5], y: command[6] };
      include(start.x, start.y);
      include(end.x, end.y);
      const candidates = new Set([
        ...cubicExtrema(start.x, command[1], command[3], end.x),
        ...cubicExtrema(start.y, command[2], command[4], end.y),
      ].filter((value) => value > 0 && value < 1));
      candidates.forEach((t) => include(
        cubicAt(start.x, command[1], command[3], end.x, t),
        cubicAt(start.y, command[2], command[4], end.y, t),
      ));
      current = end;
    } else if (command[0] === 'Z' && subpathStart) {
      include(subpathStart.x, subpathStart.y);
      current = { ...subpathStart };
    }
  }
  if (!Number.isFinite(minX)) return undefined;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Fabric PencilBrushとSVGの双方で再現できる、絶対座標の自由パス。 */
export const pathLayerSchema = z.object({
  ...layerBaseShape,
  ...layerEffectsShape,
  // 完全な水平・垂直線も保存できるよう0を許す。
  width: finiteNumberSchema.min(0).max(32_768),
  height: finiteNumberSchema.min(0).max(32_768),
  type: z.literal('path'),
  path: z.array(pathCommandSchema).min(2).max(5_000),
  /** pathコマンド固有座標系における、線幅を除いた幾何境界。 */
  pathBounds: z.object({
    x: pathCoordinateSchema,
    y: pathCoordinateSchema,
    width: finiteNumberSchema.min(0).max(32_768),
    height: finiteNumberSchema.min(0).max(32_768),
  }),
  fill: colorSchema.nullable(),
  stroke: colorSchema,
  strokeWidth: z.number().finite().min(0.5).max(200),
  strokeLineCap: z.enum(['butt', 'round', 'square']),
  strokeLineJoin: z.enum(['miter', 'round', 'bevel']),
  fillRule: z.enum(['nonzero', 'evenodd']),
});

/** Lightroom 風のレタッチ値。すべて -100〜100、0 が無補正。 */
export const imageAdjustmentsSchema = z.object({
  brightness: z.number().finite().min(-100).max(100).optional(),
  contrast: z.number().finite().min(-100).max(100).optional(),
  saturation: z.number().finite().min(-100).max(100).optional(),
  temperature: z.number().finite().min(-100).max(100).optional(),
});

/** cover クロップ。焦点は余白内の相対位置、zoom=1 はフレームを満たす最小倍率。 */
export const imageCropSchema = z.object({
  focalX: z.number().finite().min(0).max(1),
  focalY: z.number().finite().min(0).max(1),
  zoom: z.number().finite().min(1).max(10),
});

/** 透過画像のアルファ輪郭を外側へ広げるステッカー風の縁取り。 */
export const imageOutlineSchema = z.object({
  enabled: z.boolean(),
  color: colorSchema,
  width: z.number().finite().min(0.5).max(40),
});

export const imageLayerSchema = z.object({
  ...layerBaseShape,
  ...layerEffectsShape,
  type: z.literal('image'),
  assetId: uuidSchema,
  preserveAspectRatio: z.boolean(),
  adjustments: imageAdjustmentsSchema.optional(),
  /** null は明示的な解除（JSON command で optional 値を削除するため）。 */
  crop: imageCropSchema.nullable().optional(),
  outline: imageOutlineSchema.optional(),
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
  pathLayerSchema,
  imageLayerSchema,
  shapeLayerSchema,
]).superRefine((layer, context) => {
  if (layer.type !== 'path') return;
  if (layer.path[0]?.[0] !== 'M') {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'Path must start with M' });
    return;
  }
  const actual = pathGeometryBounds(layer.path);
  if (!actual) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['path'], message: 'Path commands are not drawable' });
    return;
  }
  const tolerance = 0.01;
  (['x', 'y', 'width', 'height'] as const).forEach((key) => {
    if (Math.abs(actual[key] - layer.pathBounds[key]) > tolerance) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pathBounds', key],
        message: `pathBounds.${key} does not match path geometry (expected ${actual[key]}, received ${layer.pathBounds[key]})`,
      });
    }
  });
});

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

const documentV3Schema = z.object({
  schemaVersion: z.literal(3),
  id: uuidSchema,
  name: z.string().trim().min(1).max(160),
  pages: z.array(pageSchema).min(1).max(200),
  assets: z.record(uuidSchema, assetRefSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

function migrateLegacyDocument(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const schemaVersion = (value as { schemaVersion?: number }).schemaVersion;
  if (schemaVersion === 2) return { ...(value as Record<string, unknown>), schemaVersion: 3 };
  if (schemaVersion !== 1) return value;
  const legacy = value as Record<string, unknown>;
  return {
    schemaVersion: 3,
    id: legacy.id,
    name: legacy.name,
    pages: [{ id: legacy.id, name: 'ページ 1', canvas: legacy.canvas, layerOrder: legacy.layerOrder, layers: legacy.layers }],
    assets: legacy.assets,
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
  };
}

export const documentSchema = z.preprocess(migrateLegacyDocument, documentV3Schema);

export type TextLayer = z.infer<typeof textLayerSchema>;
export type TextStroke = z.infer<typeof textStrokeSchema>;
export type TextGradient = z.infer<typeof textGradientSchema>;
export type GradientStop = z.infer<typeof gradientStopSchema>;
export type TextOuterGlow = z.infer<typeof textOuterGlowSchema>;
export type TextCharStyle = z.infer<typeof textCharStyleSchema>;
export type BlendMode = z.infer<typeof blendModeSchema>;
export type LayerDropShadow = z.infer<typeof layerDropShadowSchema>;
/** @deprecated LayerDropShadow を使用。 */
export type TextDropShadow = LayerDropShadow;
export type RectangleLayer = z.infer<typeof rectangleLayerSchema>;
export type EllipseLayer = z.infer<typeof ellipseLayerSchema>;
export type LineLayer = z.infer<typeof lineLayerSchema>;
export type PathCommand = z.infer<typeof pathCommandSchema>;
export type PathLayer = z.infer<typeof pathLayerSchema>;
export type ImageLayer = z.infer<typeof imageLayerSchema>;
export type ImageAdjustments = z.infer<typeof imageAdjustmentsSchema>;
export type ImageCrop = z.infer<typeof imageCropSchema>;
export type ImageOutline = z.infer<typeof imageOutlineSchema>;
export type ShapeKind = z.infer<typeof shapeKindSchema>;
export type ShapeLayer = z.infer<typeof shapeLayerSchema>;
export type Layer = z.infer<typeof layerSchema>;
export type LayerType = Layer['type'];
export type AssetRef = z.infer<typeof assetRefSchema>;
export type DesignPage = z.infer<typeof pageSchema>;
export type DocumentV1 = z.infer<typeof documentSchema>;

export const projectBundleSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object') return value;
  const version = (value as { version?: number }).version;
  return version === 1 || version === 2 ? { ...(value as Record<string, unknown>), version: 3 } : value;
}, z.object({
  format: z.literal('layer-studio-project'),
  version: z.literal(3),
  document: documentSchema,
  assetData: z.record(uuidSchema, z.string()),
}));

export type ProjectBundleV1 = z.infer<typeof projectBundleSchema>;

export type DocumentEnvelope = {
  revision: number;
  document: DocumentV1;
};
