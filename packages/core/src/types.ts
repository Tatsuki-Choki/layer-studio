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
};

export const textLayerSchema = z.object({
  ...layerBaseShape,
  type: z.literal('text'),
  text: z.string().max(20_000),
  fontFamily: z.enum(['Noto Sans JP', 'Noto Serif JP']),
  fontSize: z.number().finite().min(6).max(1_000),
  fontWeight: z.number().int().min(100).max(900),
  lineHeight: z.number().finite().min(0.5).max(4),
  letterSpacing: z.number().finite().min(-20).max(100),
  textAlign: z.enum(['left', 'center', 'right']),
  fill: colorSchema,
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
  type: z.literal('line'),
  stroke: colorSchema,
  strokeWidth: z.number().finite().min(1).max(200),
});

export const imageLayerSchema = z.object({
  ...layerBaseShape,
  type: z.literal('image'),
  assetId: uuidSchema,
  preserveAspectRatio: z.boolean(),
});

export const layerSchema = z.discriminatedUnion('type', [
  textLayerSchema,
  rectangleLayerSchema,
  ellipseLayerSchema,
  lineLayerSchema,
  imageLayerSchema,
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

export const documentSchema = z.object({
  schemaVersion: z.literal(1),
  id: uuidSchema,
  name: z.string().trim().min(1).max(160),
  canvas: z.object({
    width: positiveDimensionSchema,
    height: positiveDimensionSchema,
    background: colorSchema,
  }),
  layerOrder: z.array(uuidSchema),
  layers: z.record(uuidSchema, layerSchema),
  assets: z.record(uuidSchema, assetRefSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type TextLayer = z.infer<typeof textLayerSchema>;
export type RectangleLayer = z.infer<typeof rectangleLayerSchema>;
export type EllipseLayer = z.infer<typeof ellipseLayerSchema>;
export type LineLayer = z.infer<typeof lineLayerSchema>;
export type ImageLayer = z.infer<typeof imageLayerSchema>;
export type Layer = z.infer<typeof layerSchema>;
export type LayerType = Layer['type'];
export type AssetRef = z.infer<typeof assetRefSchema>;
export type DocumentV1 = z.infer<typeof documentSchema>;

export const projectBundleSchema = z.object({
  format: z.literal('layer-studio-project'),
  version: z.literal(1),
  document: documentSchema,
  assetData: z.record(uuidSchema, z.string()),
});

export type ProjectBundleV1 = z.infer<typeof projectBundleSchema>;

export type DocumentEnvelope = {
  revision: number;
  document: DocumentV1;
};
