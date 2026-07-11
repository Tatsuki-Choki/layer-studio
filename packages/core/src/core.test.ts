import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { applyCommandBatch, clipBaseFor, createDocument, createLayer, DomainError, expandGroupedLayerIds, fontFamilyStack, graphemeIndexFromCodeUnitOffset, hasImageAdjustments, hasLockedGroupMember, imageAdjustmentsMatrix, remapTextMetadataForEdit, splitGraphemes, validateDocument } from './index.js';

describe('document core', () => {
  it('creates a valid document and layer', () => {
    const document = createDocument({ id: randomUUID(), now: '2026-01-01T00:00:00.000Z' });
    const rectangle = createLayer('rectangle', { id: randomUUID() });
    const next = applyCommandBatch(document, [{ type: 'layer.create', layer: rectangle }], '2026-01-01T00:00:01.000Z');

    expect(validateDocument(next)).toEqual(next);
    expect(next.pages[0]!.layerOrder).toEqual([rectangle.id]);
    expect(document.pages[0]!.layerOrder).toEqual([]);
  });

  it('rolls back the full batch when a command fails', () => {
    const document = createDocument();
    const rectangle = createLayer('rectangle');

    expect(() => applyCommandBatch(document, [
      { type: 'layer.create', layer: rectangle },
      { type: 'layer.create', layer: rectangle },
    ])).toThrow(DomainError);
    expect(document.pages[0]!.layerOrder).toEqual([]);
  });

  it('protects locked layer content but permits visibility and unlock', () => {
    const layer = createLayer('text', { locked: true });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer }]);

    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch',
      layerId: layer.id,
      patch: { text: 'blocked' },
    }])).toThrowError(/Locked/);

    const hidden = applyCommandBatch(document, [{
      type: 'layer.patch',
      layerId: layer.id,
      patch: { visible: false, locked: false },
    }]);
    expect(hidden.pages[0]!.layers[layer.id]?.visible).toBe(false);
    expect(hidden.pages[0]!.layers[layer.id]?.locked).toBe(false);
  });

  it('aligns and distributes layers deterministically', () => {
    const layers = [
      createLayer('rectangle', { id: randomUUID(), x: 10, width: 50 }),
      createLayer('rectangle', { id: randomUUID(), x: 90, width: 50 }),
      createLayer('rectangle', { id: randomUUID(), x: 240, width: 50 }),
    ];
    const document = applyCommandBatch(createDocument({ width: 400 }), layers.map((layer) => ({
      type: 'layer.create' as const,
      layer,
    })));
    const distributed = applyCommandBatch(document, [{
      type: 'layer.align',
      layerIds: layers.map((layer) => layer.id),
      mode: 'distribute-horizontal',
      relativeTo: 'canvas',
    }]);

    expect(distributed.pages[0]!.layers[layers[0]!.id]?.x).toBe(0);
    expect(distributed.pages[0]!.layers[layers[1]!.id]?.x).toBe(175);
    expect(distributed.pages[0]!.layers[layers[2]!.id]?.x).toBe(350);
  });

  it('attaches an asset and creates an image atomically', () => {
    const assetId = randomUUID();
    const asset = {
      id: assetId,
      sha256: 'a'.repeat(64),
      mimeType: 'image/png' as const,
      width: 120,
      height: 80,
      size: 512,
      name: 'sample.png',
    };
    const image = createLayer('image', { assetId });
    const document = applyCommandBatch(createDocument(), [
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: image },
    ]);

    expect(document.assets[assetId]).toEqual(asset);
    expect(document.pages[0]!.layers[image.id]).toEqual(image);
  });

  it('stores a bounded alpha outline on image layers', () => {
    const assetId = randomUUID();
    const asset = {
      id: assetId,
      sha256: 'e'.repeat(64),
      mimeType: 'image/png' as const,
      width: 120,
      height: 80,
      size: 512,
      name: 'outline.png',
    };
    const image = createLayer('image', {
      assetId,
      outline: { enabled: true, color: '#ffffff', width: 16 },
    });
    const document = applyCommandBatch(createDocument(), [
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: image },
    ]);
    expect(document.pages[0]!.layers[image.id]).toMatchObject({ outline: image.outline });
    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch', layerId: image.id, patch: { outline: { enabled: true, color: '#fff', width: 80 } },
    }])).toThrowError();
  });

  it('duplicates, reorders, patches, and deletes layers', () => {
    const first = createLayer('rectangle', { x: 20, y: 30 });
    const second = createLayer('ellipse');
    const copyId = randomUUID();
    const document = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: first },
      { type: 'layer.create', layer: second },
      { type: 'layer.duplicate', layerIds: [first.id], newIds: [copyId], offset: 12 },
      { type: 'layer.reorder', layerIds: [first.id], toIndex: 2 },
      { type: 'layer.patch', layerId: second.id, patch: { opacity: 0.5, name: '半透明' } },
      { type: 'layer.delete', layerIds: [copyId] },
    ]);

    expect(document.pages[0]!.layerOrder).toEqual([second.id, first.id]);
    expect(document.pages[0]!.layers[second.id]?.opacity).toBe(0.5);
    expect(document.pages[0]!.layers[copyId]).toBeUndefined();
  });

  it('groups, expands selection, and ungroups layers without changing their geometry', () => {
    const first = createLayer('rectangle', { x: 10, y: 20 });
    const second = createLayer('ellipse', { x: 80, y: 90 });
    const outside = createLayer('text', { x: 200, y: 210 });
    const groupId = randomUUID();
    const document = applyCommandBatch(createDocument(), [first, second, outside].map((layer) => ({
      type: 'layer.create' as const,
      layer,
    })));

    const grouped = applyCommandBatch(document, [{
      type: 'layer.group',
      layerIds: [first.id, second.id],
      groupId,
    }]);
    const page = grouped.pages[0]!;
    expect(page.layers[first.id]?.groupId).toBe(groupId);
    expect(page.layers[second.id]?.groupId).toBe(groupId);
    expect(page.layers[outside.id]?.groupId).toBeUndefined();
    expect(expandGroupedLayerIds(page, [second.id])).toEqual([first.id, second.id]);
    expect(hasLockedGroupMember(page, [second.id])).toBe(false);
    expect(page.layers[first.id]).toMatchObject({ x: 10, y: 20 });

    const locked = applyCommandBatch(grouped, [{
      type: 'layer.patch', layerId: first.id, patch: { locked: true },
    }]);
    expect(hasLockedGroupMember(locked.pages[0]!, [second.id])).toBe(true);
    expect(hasLockedGroupMember(locked.pages[0]!, [outside.id])).toBe(false);

    const ungrouped = applyCommandBatch(grouped, [{ type: 'layer.ungroup', groupIds: [groupId] }]);
    expect(ungrouped.pages[0]!.layers[first.id]?.groupId).toBeUndefined();
    expect(ungrouped.pages[0]!.layers[second.id]?.groupId).toBeUndefined();
  });

  it('patches grouped layers atomically and protects groupId from generic patches', () => {
    const first = createLayer('rectangle', { x: 10 });
    const second = createLayer('ellipse', { x: 20 });
    const groupId = randomUUID();
    const grouped = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: first },
      { type: 'layer.create', layer: second },
      { type: 'layer.group', layerIds: [first.id, second.id], groupId },
    ]);
    const moved = applyCommandBatch(grouped, [{
      type: 'layer.patchMany',
      patches: [
        { layerId: first.id, patch: { x: 110, rotation: 12 } },
        { layerId: second.id, patch: { x: 120, rotation: 12 } },
      ],
    }]);
    expect(moved.pages[0]!.layers[first.id]).toMatchObject({ x: 110, rotation: 12 });
    expect(moved.pages[0]!.layers[second.id]).toMatchObject({ x: 120, rotation: 12 });

    const locked = applyCommandBatch(grouped, [{ type: 'layer.patch', layerId: second.id, patch: { locked: true } }]);
    expect(() => applyCommandBatch(locked, [{
      type: 'layer.patchMany',
      patches: [
        { layerId: first.id, patch: { x: 999 } },
        { layerId: second.id, patch: { x: 999 } },
      ],
    }])).toThrowError(/Locked/);
    expect(locked.pages[0]!.layers[first.id]?.x).toBe(10);
    expect(() => applyCommandBatch(grouped, [{
      type: 'layer.patch', layerId: first.id, patch: { groupId: randomUUID() },
    }])).toThrowError(/groupId cannot be patched/);
  });

  it('clears grouping from duplicates and the final member left after deletion', () => {
    const layers = [createLayer('rectangle'), createLayer('ellipse'), createLayer('text')];
    const groupId = randomUUID();
    const copyId = randomUUID();
    const grouped = applyCommandBatch(createDocument(), [
      ...layers.map((layer) => ({ type: 'layer.create' as const, layer })),
      { type: 'layer.group', layerIds: layers.map((layer) => layer.id), groupId },
      { type: 'layer.duplicate', layerIds: [layers[0]!.id], newIds: [copyId], offset: 10 },
    ]);
    expect(grouped.pages[0]!.layers[copyId]?.groupId).toBeUndefined();

    const reduced = applyCommandBatch(grouped, [{
      type: 'layer.delete',
      layerIds: [layers[0]!.id, layers[1]!.id],
    }]);
    expect(reduced.pages[0]!.layers[layers[2]!.id]?.groupId).toBeUndefined();
  });

  it('duplicates clipping pairs as one ordered block without changing the original base', () => {
    const base = createLayer('rectangle');
    const clipped = createLayer('ellipse', { clipToBelow: true });
    const baseCopyId = randomUUID();
    const clippedCopyId = randomUUID();
    const document = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: base },
      { type: 'layer.create', layer: clipped },
      {
        type: 'layer.duplicate',
        layerIds: [base.id, clipped.id],
        newIds: [baseCopyId, clippedCopyId],
        offset: 20,
      },
    ]);
    const page = document.pages[0]!;
    expect(page.layerOrder).toEqual([base.id, clipped.id, baseCopyId, clippedCopyId]);
    expect(clipBaseFor(page, clipped.id)?.id).toBe(base.id);
    expect(clipBaseFor(page, clippedCopyId)?.id).toBe(baseCopyId);
  });

  it('supports blend modes and drop shadows on every layer type without breaking old data', () => {
    const shadow = { enabled: true, color: '#102030', offsetX: 8, offsetY: -4, blur: 12, opacity: 0.45 };
    const assetId = randomUUID();
    const asset = {
      id: assetId,
      sha256: 'b'.repeat(64),
      mimeType: 'image/png' as const,
      width: 120,
      height: 80,
      size: 512,
      name: 'effects.png',
    };
    const layers = [
      createLayer('text', { blendMode: 'multiply', dropShadow: shadow }),
      createLayer('rectangle', { blendMode: 'screen', dropShadow: shadow }),
      createLayer('ellipse', { blendMode: 'overlay', dropShadow: shadow }),
      createLayer('line', { blendMode: 'multiply', dropShadow: shadow }),
      createLayer('shape', { shape: 'star', blendMode: 'screen', dropShadow: shadow }),
      createLayer('image', { assetId, blendMode: 'overlay', dropShadow: shadow }),
    ];
    const document = applyCommandBatch(createDocument(), [
      { type: 'asset.attach', asset },
      ...layers.map((layer) => ({ type: 'layer.create' as const, layer })),
    ]);

    layers.forEach((layer) => {
      expect(document.pages[0]!.layers[layer.id]?.blendMode).toBe(layer.blendMode);
      expect(document.pages[0]!.layers[layer.id]?.dropShadow).toEqual(shadow);
    });

    // エフェクト項目を持たない従来データも引き続きそのまま読める。
    const oldStyleLayer = createLayer('rectangle');
    const oldStyleDocument = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: oldStyleLayer }]);
    const validated = validateDocument(structuredClone(oldStyleDocument));
    expect(validated.pages[0]!.layers[oldStyleLayer.id]?.blendMode).toBeUndefined();
    expect(validated.pages[0]!.layers[oldStyleLayer.id]?.dropShadow).toBeUndefined();

    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch',
      layerId: layers[0]!.id,
      patch: { blendMode: 'difference' },
    }])).toThrowError(/Invalid enum value/);
  });

  it('stores character-range color and weight overrides on text layers', () => {
    const text = createLayer('text', {
      text: 'この夏、できる',
      charStyles: {
        3: { fill: '#ef5b3f', fontWeight: 800 },
        4: { fill: '#ef5b3f' },
      },
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: text }]);
    expect(document.pages[0]!.layers[text.id]).toMatchObject({ charStyles: text.charStyles });
    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch', layerId: text.id, patch: { charStyles: { 0: { fontWeight: 950 } } },
    }])).toThrowError();
  });

  it('accepts an installed custom CSS font family', () => {
    const text = createLayer('text', { fontFamily: 'Klee' });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: text }]);
    expect(document.pages[0]!.layers[text.id]).toMatchObject({ fontFamily: 'Klee' });
  });

  it('moves character metadata when text is inserted from the inspector', () => {
    const text = createLayer('text', {
      text: 'ABCDE',
      charSizes: { 2: 80, 4: 90 },
      charStyles: { 2: { fill: '#ff0000' }, 4: { fontWeight: 800 } },
      kerning: { 1: 3, 3: -2 },
    });
    const patch = remapTextMetadataForEdit(text, 'ABxxCDE');
    expect(patch.charSizes).toEqual({ 4: 80, 6: 90 });
    expect(patch.charStyles).toEqual({ 4: { fill: '#ff0000' }, 6: { fontWeight: 800 } });
    // 変更境界に接するgapは破棄し、それより後ろだけ移動する。
    expect(patch.kerning).toEqual({ 5: -2 });
  });

  it('uses grapheme indexes for flags, combining marks, and ZWJ emoji', () => {
    const value = 'A🇯🇵é👨‍👩‍👧‍👦B';
    expect(splitGraphemes(value)).toEqual(['A', '🇯🇵', 'é', '👨‍👩‍👧‍👦', 'B']);
    expect(graphemeIndexFromCodeUnitOffset(value, value.indexOf('B'))).toBe(4);
    const text = createLayer('text', { text: value, charStyles: { 4: { fill: '#ff0000' } } });
    expect(remapTextMetadataForEdit(text, `X${value}`).charStyles).toEqual({ 5: { fill: '#ff0000' } });
    expect(fontFamilyStack('Arial Narrow, serif')).toBe('"Arial Narrow", serif');
  });

  it('creates, patches, and validates editable freeform paths', () => {
    const path = createLayer('path', {
      x: 30,
      y: 40,
      width: 160,
      height: 80,
      path: [['M', 10, 20], ['Q', 90, 20, 170, 100]],
      pathBounds: { x: 10, y: 20, width: 160, height: 80 },
      stroke: '#123456',
      strokeWidth: 12,
    });
    const document = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: path },
      { type: 'layer.patch', layerId: path.id, patch: { strokeLineCap: 'square', strokeWidth: 16 } },
    ]);
    expect(document.pages[0]!.layers[path.id]).toMatchObject({
      type: 'path',
      strokeLineCap: 'square',
      strokeWidth: 16,
      pathBounds: { x: 10, y: 20, width: 160, height: 80 },
    });
    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch', layerId: path.id, patch: { path: [['A', 1, 2]] },
    }])).toThrowError();
    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch', layerId: path.id, patch: { pathBounds: { x: 0, y: 0, width: 1, height: 1 } },
    }])).toThrowError(/does not match path geometry/);
  });

  it('rejects a fake second dimension on a geometrically horizontal path', () => {
    const path = createLayer('path', {
      width: 100,
      height: 0,
      path: [['M', 0, 20], ['L', 100, 20]],
      pathBounds: { x: 0, y: 20, width: 100, height: 0 },
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: path }]);
    expect(() => applyCommandBatch(document, [{
      type: 'layer.patch', layerId: path.id, patch: { height: 50 },
    }])).toThrowError(/no scalable source height/);
  });

  it('rejects an image whose asset is not attached', () => {
    const image = createLayer('image', { assetId: randomUUID() });
    expect(() => applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: image }]))
      .toThrowError(/Image asset not found/);
  });

  it('creates, edits, reorders, and deletes pages atomically', () => {
    const document = createDocument();
    const page = { id: randomUUID(), name: 'ページ 2', canvas: { ...document.pages[0]!.canvas, background: '#ffeeee' }, layerOrder: [], layers: {} };
    const layer = createLayer('text');
    const next = applyCommandBatch(document, [
      { type: 'page.create', page },
      { type: 'layer.create', pageId: page.id, layer },
      { type: 'page.reorder', pageId: page.id, toIndex: 0 },
    ]);
    expect(next.pages[0]!.id).toBe(page.id);
    expect(next.pages[0]!.layers[layer.id]).toEqual(layer);
    const deleted = applyCommandBatch(next, [{ type: 'page.delete', pageId: page.id }]);
    expect(deleted.pages).toHaveLength(1);
  });

  it('migrates a legacy single-canvas document into the first page', () => {
    const current = createDocument();
    const page = current.pages[0]!;
    const legacy = { ...current, schemaVersion: 1, canvas: page.canvas, layerOrder: page.layerOrder, layers: page.layers };
    delete (legacy as any).pages;
    const migrated = validateDocument(legacy);
    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.pages[0]!.id).toBe(current.id);
    expect(migrated.pages[0]!.canvas).toEqual(page.canvas);
  });

  it('upgrades v2 documents without discarding their layers', () => {
    const current = createDocument();
    const rectangle = createLayer('rectangle');
    const v3 = applyCommandBatch(current, [{ type: 'layer.create', layer: rectangle }]);
    const v2 = { ...structuredClone(v3), schemaVersion: 2 };
    const migrated = validateDocument(v2);
    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.pages[0]!.layers[rectangle.id]).toMatchObject({ id: rectangle.id, type: 'rectangle' });
  });
});

describe('image adjustments color matrix', () => {
  const apply = (matrix: number[], rgb: [number, number, number]): [number, number, number] => {
    const input = [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1];
    const output = [0, 1, 2].map((row) =>
      matrix[row * 5]! * input[0]! + matrix[row * 5 + 1]! * input[1]! + matrix[row * 5 + 2]! * input[2]!
      + matrix[row * 5 + 3]! * input[3]! + matrix[row * 5 + 4]!);
    return [output[0]! * 255, output[1]! * 255, output[2]! * 255];
  };

  it('returns identity when all values are zero', () => {
    expect(hasImageAdjustments({ brightness: 0, contrast: 0, saturation: 0, temperature: 0 })).toBe(false);
    expect(hasImageAdjustments(undefined)).toBe(false);
    const matrix = imageAdjustmentsMatrix({});
    expect(apply(matrix, [93, 120, 255]).map(Math.round)).toEqual([93, 120, 255]);
  });

  it('brightness lifts mid gray, temperature shifts red/blue balance', () => {
    expect(hasImageAdjustments({ brightness: 10 })).toBe(true);
    const bright = apply(imageAdjustmentsMatrix({ brightness: 50 }), [128, 128, 128]);
    expect(bright[0]).toBeGreaterThan(180); // 128 + 0.25*255 ≒ 192
    const warm = apply(imageAdjustmentsMatrix({ temperature: 100 }), [128, 128, 128]);
    expect(warm[0]).toBeGreaterThan(warm[2] + 40); // R が上がり B が下がる
    const desaturated = apply(imageAdjustmentsMatrix({ saturation: -100 }), [255, 0, 0]);
    expect(Math.abs(desaturated[0] - desaturated[1])).toBeLessThan(1); // 完全脱色でグレー化
    expect(Math.abs(desaturated[1] - desaturated[2])).toBeLessThan(1);
  });
});
