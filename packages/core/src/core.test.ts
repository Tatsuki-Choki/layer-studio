import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { applyCommandBatch, createDocument, createLayer, DomainError, hasImageAdjustments, imageAdjustmentsMatrix, validateDocument } from './index.js';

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
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.pages[0]!.id).toBe(current.id);
    expect(migrated.pages[0]!.canvas).toEqual(page.canvas);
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
