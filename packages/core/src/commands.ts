import { z } from 'zod';
import { assetRefSchema, documentSchema, layerSchema, pageSchema, uuidSchema, type DesignPage, type DocumentV1, type Layer } from './types.js';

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
    pageId: uuidSchema.optional(),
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
    pageId: uuidSchema.optional(),
    layer: layerSchema,
    index: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('layer.patch'),
    pageId: uuidSchema.optional(),
    layerId: uuidSchema,
    patch: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal('layer.patchMany'),
    pageId: uuidSchema.optional(),
    patches: z.array(z.object({
      layerId: uuidSchema,
      patch: z.record(z.unknown()),
    })).min(1).max(500),
  }),
  z.object({
    type: z.literal('layer.group'),
    pageId: uuidSchema.optional(),
    layerIds: z.array(uuidSchema).min(2).max(500),
    groupId: uuidSchema,
  }),
  z.object({
    type: z.literal('layer.ungroup'),
    pageId: uuidSchema.optional(),
    groupIds: z.array(uuidSchema).min(1).max(500),
  }),
  z.object({
    type: z.literal('layer.delete'),
    pageId: uuidSchema.optional(),
    layerIds: z.array(uuidSchema).min(1),
  }),
  z.object({
    type: z.literal('layer.duplicate'),
    pageId: uuidSchema.optional(),
    layerIds: z.array(uuidSchema).min(1),
    newIds: z.array(uuidSchema).min(1),
    offset: z.number().finite().default(20),
  }),
  z.object({
    type: z.literal('layer.reorder'),
    pageId: uuidSchema.optional(),
    layerIds: z.array(uuidSchema).min(1),
    toIndex: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('layer.align'),
    pageId: uuidSchema.optional(),
    layerIds: z.array(uuidSchema).min(1),
    mode: alignmentModeSchema,
    relativeTo: z.enum(['selection', 'canvas']).default('selection'),
  }),
  z.object({ type: z.literal('page.create'), page: pageSchema, index: z.number().int().min(0).optional() }),
  z.object({ type: z.literal('page.delete'), pageId: uuidSchema }),
  z.object({ type: z.literal('page.reorder'), pageId: uuidSchema, toIndex: z.number().int().min(0) }),
]);

export const editorCommandSchema = editorCommandUnionSchema.superRefine((value, context) => {
  if (value.type === 'layer.duplicate' && value.layerIds.length !== value.newIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'layerIds and newIds must have the same length',
    });
  }
  const ids = value.type === 'layer.patchMany'
    ? value.patches.map((item) => item.layerId)
    : value.type === 'layer.group'
      ? value.layerIds
      : value.type === 'layer.ungroup'
        ? value.groupIds
        : undefined;
  if (ids && new Set(ids).size !== ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `${value.type} contains duplicate ids` });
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

function commandPage(document: DocumentV1, pageId?: string): DesignPage {
  const page = pageId ? document.pages.find((candidate) => candidate.id === pageId) : document.pages[0];
  if (!page) throw new DomainError(`Page not found: ${pageId ?? 'first'}`, 'NOT_FOUND');
  return page;
}

function requireLayer(page: DesignPage, id: string): Layer {
  const layer = page.layers[id];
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

function assertPageInvariants(document: DocumentV1, page: DesignPage): void {
  const order = page.layerOrder;
  if (new Set(order).size !== order.length) throw new DomainError('layerOrder contains duplicates', 'INVARIANT_VIOLATION');
  const layerIds = Object.keys(page.layers);
  if (order.length !== layerIds.length || layerIds.some((id) => !order.includes(id))) {
    throw new DomainError('layerOrder and layers are inconsistent', 'INVARIANT_VIOLATION');
  }
  for (const layer of Object.values(page.layers)) {
    if (layer.type === 'image' && !document.assets[layer.assetId]) throw new DomainError(`Image asset not found: ${layer.assetId}`, 'INVARIANT_VIOLATION');
  }
  const groupCounts = new Map<string, number>();
  for (const layer of Object.values(page.layers)) {
    if (layer.groupId) groupCounts.set(layer.groupId, (groupCounts.get(layer.groupId) ?? 0) + 1);
  }
  for (const [groupId, count] of groupCounts) {
    if (count < 2) throw new DomainError(`Group must contain at least 2 layers: ${groupId}`, 'INVARIANT_VIOLATION');
  }
}

function assertInvariants(document: DocumentV1): void {
  const parsed = documentSchema.safeParse(document);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid document', 'INVARIANT_VIOLATION');
  }

  if (new Set(document.pages.map((page) => page.id)).size !== document.pages.length) throw new DomainError('Page ids must be unique', 'INVARIANT_VIOLATION');
  document.pages.forEach((page) => assertPageInvariants(document, page));
}

function boundsOf(layers: Layer[]) {
  const left = Math.min(...layers.map((layer) => layer.x));
  const top = Math.min(...layers.map((layer) => layer.y));
  const right = Math.max(...layers.map((layer) => layer.x + layer.width));
  const bottom = Math.max(...layers.map((layer) => layer.y + layer.height));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function alignLayers(page: DesignPage, command: Extract<EditorCommand, { type: 'layer.align' }>): void {
  const layers = command.layerIds.map((id) => requireLayer(page, id));
  layers.forEach((layer) => assertUnlocked(layer, 'aligned'));
  if (layers.length === 0) return;

  const selectionBounds = boundsOf(layers);
  const target = command.relativeTo === 'canvas'
    ? { left: 0, top: 0, right: page.canvas.width, bottom: page.canvas.height, width: page.canvas.width, height: page.canvas.height }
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

/** layer.patch と layer.patchMany が同じロック・型検証を通る唯一の実装。 */
function applyLayerPatch(page: DesignPage, layerId: string, patch: Record<string, unknown>): void {
  const layer = requireLayer(page, layerId);
  if (layer.locked) {
    const invalidKey = Object.keys(patch).find((key) => !editableWhileLocked.has(key));
    if (invalidKey) assertUnlocked(layer, 'modified');
  }
  if ('id' in patch || 'type' in patch || 'groupId' in patch) {
    throw new DomainError('Layer id, type, and groupId cannot be patched', 'INVALID_COMMAND');
  }
  if (layer.type === 'path') {
    if (layer.pathBounds.width === 0 && patch.width !== undefined && patch.width !== 0) {
      throw new DomainError('A vertical path has no scalable source width', 'INVALID_COMMAND');
    }
    if (layer.pathBounds.height === 0 && patch.height !== undefined && patch.height !== 0) {
      throw new DomainError('A horizontal path has no scalable source height', 'INVALID_COMMAND');
    }
  }
  const parsed = layerSchema.safeParse({ ...layer, ...patch });
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message ?? 'Invalid layer patch', 'INVALID_COMMAND');
  }
  page.layers[layerId] = parsed.data;
}

/** 削除などで1レイヤーだけ残ったgroupIdを解除し、常に2件以上の不変条件を保つ。 */
function removeSingletonGroups(page: DesignPage, groupIds: Iterable<string>): void {
  for (const groupId of groupIds) {
    const members = Object.values(page.layers).filter((layer) => layer.groupId === groupId);
    if (members.length === 1) delete members[0]!.groupId;
  }
}

function applyCommand(document: DocumentV1, command: EditorCommand): void {
  const page = command.type.startsWith('layer.') || command.type === 'document.patch'
    ? commandPage(document, 'pageId' in command ? command.pageId : undefined)
    : undefined;
  switch (command.type) {
    case 'document.patch':
      if (command.patch.name !== undefined) document.name = command.patch.name;
      if (command.patch.canvas?.width !== undefined) page!.canvas.width = command.patch.canvas.width;
      if (command.patch.canvas?.height !== undefined) page!.canvas.height = command.patch.canvas.height;
      if (command.patch.canvas?.background !== undefined) page!.canvas.background = command.patch.canvas.background;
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
      if (page!.layers[command.layer.id]) {
        throw new DomainError(`Layer already exists: ${command.layer.id}`, 'INVALID_COMMAND');
      }
      page!.layers[command.layer.id] = structuredClone(command.layer);
      const index = command.index === undefined
        ? page!.layerOrder.length
        : Math.min(command.index, page!.layerOrder.length);
      page!.layerOrder.splice(index, 0, command.layer.id);
      return;
    }
    case 'layer.patch': {
      applyLayerPatch(page!, command.layerId, command.patch);
      return;
    }
    case 'layer.patchMany':
      command.patches.forEach(({ layerId, patch }) => applyLayerPatch(page!, layerId, patch));
      return;
    case 'layer.group': {
      if (Object.values(page!.layers).some((layer) => layer.groupId === command.groupId)) {
        throw new DomainError(`Group id already exists: ${command.groupId}`, 'INVALID_COMMAND');
      }
      const layers = command.layerIds.map((id) => requireLayer(page!, id));
      layers.forEach((layer) => assertUnlocked(layer, 'grouped'));
      const grouped = layers.find((layer) => layer.groupId);
      if (grouped) throw new DomainError(`Layer is already grouped: ${grouped.id}`, 'INVALID_COMMAND');
      layers.forEach((layer) => { layer.groupId = command.groupId; });
      return;
    }
    case 'layer.ungroup': {
      const requested = new Set(command.groupIds);
      const layers = Object.values(page!.layers).filter((layer) => layer.groupId && requested.has(layer.groupId));
      const found = new Set(layers.map((layer) => layer.groupId));
      const missing = command.groupIds.find((groupId) => !found.has(groupId));
      if (missing) throw new DomainError(`Group not found: ${missing}`, 'NOT_FOUND');
      layers.forEach((layer) => assertUnlocked(layer, 'ungrouped'));
      layers.forEach((layer) => { delete layer.groupId; });
      return;
    }
    case 'layer.delete': {
      const affectedGroups = new Set(command.layerIds.map((id) => requireLayer(page!, id).groupId).filter((id): id is string => Boolean(id)));
      command.layerIds.forEach((id) => assertUnlocked(requireLayer(page!, id), 'deleted'));
      command.layerIds.forEach((id) => { delete page!.layers[id]; });
      page!.layerOrder = page!.layerOrder.filter((id) => !command.layerIds.includes(id));
      removeSingletonGroups(page!, affectedGroups);
      return;
    }
    case 'layer.duplicate': {
      const pairs = command.layerIds.map((id, index) => {
        const source = requireLayer(page!, id);
        const newId = command.newIds[index];
        if (!newId || page!.layers[newId] || command.newIds.indexOf(newId) !== index) {
          throw new DomainError(`Invalid duplicate id: ${newId ?? 'missing'}`, 'INVALID_COMMAND');
        }
        return { source, newId };
      });
      const idMap = new Map(pairs.map(({ source, newId }) => [source.id, newId]));
      pairs.forEach(({ source, newId }) => {
        const duplicate = structuredClone(source);
        duplicate.id = newId;
        duplicate.name = `${source.name} のコピー`;
        duplicate.x += command.offset;
        duplicate.y += command.offset;
        duplicate.locked = false;
        delete duplicate.groupId;
        page!.layers[newId] = duplicate;
      });
      // 複製を原本ごとに挟むと「基底, 基底コピー, クリップ」の順になり、元クリップの
      // 参照先が変わる。選択範囲の直後へ1ブロックで置き、内部の重なり順を維持する。
      const orderedSources = page!.layerOrder.filter((id) => idMap.has(id));
      const insertAfter = Math.max(...orderedSources.map((id) => page!.layerOrder.indexOf(id))) + 1;
      page!.layerOrder.splice(insertAfter, 0, ...orderedSources.map((id) => idMap.get(id)!));
      return;
    }
    case 'layer.reorder': {
      command.layerIds.forEach((id) => assertUnlocked(requireLayer(page!, id), 'reordered'));
      const moving = page!.layerOrder.filter((id) => command.layerIds.includes(id));
      const remaining = page!.layerOrder.filter((id) => !command.layerIds.includes(id));
      const index = Math.min(command.toIndex, remaining.length);
      remaining.splice(index, 0, ...moving);
      page!.layerOrder = remaining;
      return;
    }
    case 'layer.align':
      alignLayers(page!, command);
      return;
    case 'page.create': {
      if (document.pages.some((candidate) => candidate.id === command.page.id)) throw new DomainError(`Page already exists: ${command.page.id}`, 'INVALID_COMMAND');
      const index = command.index === undefined ? document.pages.length : Math.min(command.index, document.pages.length);
      document.pages.splice(index, 0, structuredClone(command.page));
      return;
    }
    case 'page.delete':
      if (document.pages.length === 1) throw new DomainError('A document must contain at least one page', 'INVALID_COMMAND');
      if (!document.pages.some((candidate) => candidate.id === command.pageId)) throw new DomainError(`Page not found: ${command.pageId}`, 'NOT_FOUND');
      document.pages = document.pages.filter((candidate) => candidate.id !== command.pageId);
      return;
    case 'page.reorder': {
      const index = document.pages.findIndex((candidate) => candidate.id === command.pageId);
      if (index < 0) throw new DomainError(`Page not found: ${command.pageId}`, 'NOT_FOUND');
      const [moving] = document.pages.splice(index, 1);
      document.pages.splice(Math.min(command.toIndex, document.pages.length), 0, moving!);
      return;
    }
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
  // 旧形式→現行形式のマイグレーションは documentSchema の z.preprocess が行う。
  const parsed = documentSchema.parse(document);
  assertInvariants(parsed);
  return parsed;
}
