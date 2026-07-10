import { z } from 'zod';
import { assetRefSchema, documentSchema, layerSchema, uuidSchema, type DocumentV1, type Layer } from './types.js';

export const alignmentModeSchema = z.enum([
  'left',
  'horizontal-center',
  'right',
  'top',
  'vertical-center',
  'bottom',
  'distribute-horizontal',
  'distribute-vertical',
]);

const editorCommandUnionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('document.patch'),
    patch: z.object({
      name: z.string().trim().min(1).max(160).optional(),
      canvas: z.object({
        width: z.number().finite().min(1).max(32_768).optional(),
        height: z.number().finite().min(1).max(32_768).optional(),
        background: z.string().min(1).max(128).optional(),
      }).optional(),
    }),
  }),
  z.object({
    type: z.literal('asset.attach'),
    asset: assetRefSchema,
  }),
  z.object({
    type: z.literal('layer.create'),
    layer: layerSchema,
    index: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('layer.patch'),
    layerId: uuidSchema,
    patch: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal('layer.delete'),
    layerIds: z.array(uuidSchema).min(1),
  }),
  z.object({
    type: z.literal('layer.duplicate'),
    layerIds: z.array(uuidSchema).min(1),
    newIds: z.array(uuidSchema).min(1),
    offset: z.number().finite().default(20),
  }),
  z.object({
    type: z.literal('layer.reorder'),
    layerIds: z.array(uuidSchema).min(1),
    toIndex: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('layer.align'),
    layerIds: z.array(uuidSchema).min(1),
    mode: alignmentModeSchema,
    relativeTo: z.enum(['selection', 'canvas']).default('selection'),
  }),
]);

export const editorCommandSchema = editorCommandUnionSchema.superRefine((value, context) => {
  if (value.type === 'layer.duplicate' && value.layerIds.length !== value.newIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'layerIds and newIds must have the same length',
    });
  }
});

export const commandBatchSchema = z.object({
  commandId: uuidSchema,
  clientId: uuidSchema,
  baseRevision: z.number().int().min(0),
  commands: z.array(editorCommandSchema).min(1).max(100),
});

export type EditorCommand = z.infer<typeof editorCommandSchema>;
export type CommandBatch = z.infer<typeof commandBatchSchema>;
export type AlignmentMode = z.infer<typeof alignmentModeSchema>;

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'NOT_FOUND'
      | 'LOCKED'
      | 'INVALID_COMMAND'
      | 'INVARIANT_VIOLATION',
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

const editableWhileLocked = new Set(['name', 'visible', 'locked']);

function cloneDocument(document: DocumentV1): DocumentV1 {
  return structuredClone(document);
}

function requireLayer(document: DocumentV1, id: string): Layer {
  const layer = document.layers[id];
  if (!layer) {
    throw new DomainError(`Layer not found: ${id}`, 'NOT_FOUND');
  }
  return layer;
}

function assertUnlocked(layer: Layer, operation: string): void {
  if (layer.locked) {
    throw new DomainError(`Locked layer cannot be ${operation}: ${layer.id}`, 'LOCKED');
  }
}

function assertInvariants(document: DocumentV1): void {
  const parsed = documentSchema.safeParse(document);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid document', 'INVARIANT_VIOLATION');
  }

  const order = document.layerOrder;
  if (new Set(order).size !== order.length) {
    throw new DomainError('layerOrder contains duplicates', 'INVARIANT_VIOLATION');
  }

  const layerIds = Object.keys(document.layers);
  if (order.length !== layerIds.length || layerIds.some((id) => !order.includes(id))) {
    throw new DomainError('layerOrder and layers are inconsistent', 'INVARIANT_VIOLATION');
  }

  for (const layer of Object.values(document.layers)) {
    if (layer.type === 'image' && !document.assets[layer.assetId]) {
      throw new DomainError(`Image asset not found: ${layer.assetId}`, 'INVARIANT_VIOLATION');
    }
  }
}

function boundsOf(layers: Layer[]) {
  const left = Math.min(...layers.map((layer) => layer.x));
  const top = Math.min(...layers.map((layer) => layer.y));
  const right = Math.max(...layers.map((layer) => layer.x + layer.width));
  const bottom = Math.max(...layers.map((layer) => layer.y + layer.height));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function alignLayers(document: DocumentV1, command: Extract<EditorCommand, { type: 'layer.align' }>): void {
  const layers = command.layerIds.map((id) => requireLayer(document, id));
  layers.forEach((layer) => assertUnlocked(layer, 'aligned'));
  if (layers.length === 0) return;

  const selectionBounds = boundsOf(layers);
  const target = command.relativeTo === 'canvas'
    ? { left: 0, top: 0, right: document.canvas.width, bottom: document.canvas.height, width: document.canvas.width, height: document.canvas.height }
    : selectionBounds;

  switch (command.mode) {
    case 'left':
      layers.forEach((layer) => { layer.x = target.left; });
      break;
    case 'horizontal-center':
      layers.forEach((layer) => { layer.x = target.left + (target.width - layer.width) / 2; });
      break;
    case 'right':
      layers.forEach((layer) => { layer.x = target.right - layer.width; });
      break;
    case 'top':
      layers.forEach((layer) => { layer.y = target.top; });
      break;
    case 'vertical-center':
      layers.forEach((layer) => { layer.y = target.top + (target.height - layer.height) / 2; });
      break;
    case 'bottom':
      layers.forEach((layer) => { layer.y = target.bottom - layer.height; });
      break;
    case 'distribute-horizontal': {
      if (layers.length < 3) throw new DomainError('Horizontal distribution needs at least 3 layers', 'INVALID_COMMAND');
      const sorted = [...layers].sort((a, b) => a.x - b.x);
      const totalWidth = sorted.reduce((sum, layer) => sum + layer.width, 0);
      const gap = (target.width - totalWidth) / (sorted.length - 1);
      let cursor = target.left;
      sorted.forEach((layer) => { layer.x = cursor; cursor += layer.width + gap; });
      break;
    }
    case 'distribute-vertical': {
      if (layers.length < 3) throw new DomainError('Vertical distribution needs at least 3 layers', 'INVALID_COMMAND');
      const sorted = [...layers].sort((a, b) => a.y - b.y);
      const totalHeight = sorted.reduce((sum, layer) => sum + layer.height, 0);
      const gap = (target.height - totalHeight) / (sorted.length - 1);
      let cursor = target.top;
      sorted.forEach((layer) => { layer.y = cursor; cursor += layer.height + gap; });
      break;
    }
  }
}

function applyCommand(document: DocumentV1, command: EditorCommand): void {
  switch (command.type) {
    case 'document.patch':
      if (command.patch.name !== undefined) document.name = command.patch.name;
      if (command.patch.canvas?.width !== undefined) document.canvas.width = command.patch.canvas.width;
      if (command.patch.canvas?.height !== undefined) document.canvas.height = command.patch.canvas.height;
      if (command.patch.canvas?.background !== undefined) document.canvas.background = command.patch.canvas.background;
      return;
    case 'asset.attach': {
      const existing = document.assets[command.asset.id];
      if (existing && existing.sha256 !== command.asset.sha256) {
        throw new DomainError(`Asset id already exists: ${command.asset.id}`, 'INVALID_COMMAND');
      }
      document.assets[command.asset.id] = structuredClone(command.asset);
      return;
    }
    case 'layer.create': {
      if (document.layers[command.layer.id]) {
        throw new DomainError(`Layer already exists: ${command.layer.id}`, 'INVALID_COMMAND');
      }
      document.layers[command.layer.id] = structuredClone(command.layer);
      const index = command.index === undefined
        ? document.layerOrder.length
        : Math.min(command.index, document.layerOrder.length);
      document.layerOrder.splice(index, 0, command.layer.id);
      return;
    }
    case 'layer.patch': {
      const layer = requireLayer(document, command.layerId);
      if (layer.locked) {
        const invalidKey = Object.keys(command.patch).find((key) => !editableWhileLocked.has(key));
        if (invalidKey) assertUnlocked(layer, 'modified');
      }
      if ('id' in command.patch || 'type' in command.patch) {
        throw new DomainError('Layer id and type cannot be patched', 'INVALID_COMMAND');
      }
      const merged = { ...layer, ...command.patch };
      const parsed = layerSchema.safeParse(merged);
      if (!parsed.success) {
        throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid layer patch', 'INVALID_COMMAND');
      }
      document.layers[command.layerId] = parsed.data;
      return;
    }
    case 'layer.delete':
      command.layerIds.forEach((id) => assertUnlocked(requireLayer(document, id), 'deleted'));
      command.layerIds.forEach((id) => { delete document.layers[id]; });
      document.layerOrder = document.layerOrder.filter((id) => !command.layerIds.includes(id));
      return;
    case 'layer.duplicate':
      command.layerIds.forEach((id, index) => {
        const source = requireLayer(document, id);
        const newId = command.newIds[index];
        if (!newId || document.layers[newId]) {
          throw new DomainError(`Invalid duplicate id: ${newId ?? 'missing'}`, 'INVALID_COMMAND');
        }
        const duplicate = structuredClone(source);
        duplicate.id = newId;
        duplicate.name = `${source.name} のコピー`;
        duplicate.x += command.offset;
        duplicate.y += command.offset;
        duplicate.locked = false;
        document.layers[newId] = duplicate;
        const sourceIndex = document.layerOrder.indexOf(id);
        document.layerOrder.splice(sourceIndex + 1, 0, newId);
      });
      return;
    case 'layer.reorder': {
      command.layerIds.forEach((id) => assertUnlocked(requireLayer(document, id), 'reordered'));
      const moving = document.layerOrder.filter((id) => command.layerIds.includes(id));
      const remaining = document.layerOrder.filter((id) => !command.layerIds.includes(id));
      const index = Math.min(command.toIndex, remaining.length);
      remaining.splice(index, 0, ...moving);
      document.layerOrder = remaining;
      return;
    }
    case 'layer.align':
      alignLayers(document, command);
      return;
  }
}

export function applyCommandBatch(document: DocumentV1, commands: EditorCommand[], now = new Date().toISOString()): DocumentV1 {
  const next = cloneDocument(document);
  for (const rawCommand of commands) {
    const parsed = editorCommandSchema.safeParse(rawCommand);
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid command', 'INVALID_COMMAND');
    }
    applyCommand(next, parsed.data);
  }
  next.updatedAt = now;
  assertInvariants(next);
  return next;
}

export function validateDocument(document: unknown): DocumentV1 {
  const parsed = documentSchema.parse(document);
  assertInvariants(parsed);
  return parsed;
}
