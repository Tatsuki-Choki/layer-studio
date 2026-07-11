import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDocument, createLayer, gradientStopSchema, textGradientSchema, validateDocument } from './index.js';
import type { TextGradient } from './index.js';

describe('textGradientSchema', () => {
  it('migrates the legacy { from, to } shape into two stops', () => {
    const legacy = { enabled: true, angle: 45, from: '#ff0000', to: '#0000ff' };

    const migrated = textGradientSchema.parse(legacy);

    expect(migrated).toEqual({
      enabled: true,
      angle: 45,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    });
  });

  it('leaves an already-migrated stops document untouched', () => {
    const current: TextGradient = {
      enabled: true,
      angle: 0,
      stops: [
        { offset: 0, color: '#111111' },
        { offset: 0.5, color: '#222222', opacity: 0.5 },
        { offset: 1, color: '#333333' },
      ],
    };

    expect(textGradientSchema.parse(current)).toEqual(current);
  });

  it('accepts the minimum of 2 stops', () => {
    const gradient = {
      enabled: true,
      angle: 0,
      stops: [
        { offset: 0, color: '#000000' },
        { offset: 1, color: '#ffffff' },
      ],
    };

    expect(textGradientSchema.parse(gradient)).toEqual(gradient);
  });

  it('accepts the maximum of 32 stops', () => {
    const stops = Array.from({ length: 32 }, (_, index) => ({
      offset: index / 31,
      color: '#abcdef',
    }));

    expect(textGradientSchema.parse({ enabled: true, angle: 0, stops })).toEqual({
      enabled: true,
      angle: 0,
      stops,
    });
  });

  it('rejects fewer than 2 stops', () => {
    expect(() => textGradientSchema.parse({
      enabled: true,
      angle: 0,
      stops: [{ offset: 0, color: '#000000' }],
    })).toThrow();
  });

  it('rejects more than 32 stops', () => {
    const stops = Array.from({ length: 33 }, (_, index) => ({
      offset: index / 32,
      color: '#abcdef',
    }));

    expect(() => textGradientSchema.parse({ enabled: true, angle: 0, stops })).toThrow();
  });

  it('rejects offsets outside 0..1', () => {
    expect(() => gradientStopSchema.parse({ offset: -0.01, color: '#000000' })).toThrow();
    expect(() => gradientStopSchema.parse({ offset: 1.01, color: '#000000' })).toThrow();
    expect(gradientStopSchema.parse({ offset: 0, color: '#000000' }).offset).toBe(0);
    expect(gradientStopSchema.parse({ offset: 1, color: '#000000' }).offset).toBe(1);
  });

  it('rejects an opacity outside 0..1', () => {
    expect(() => gradientStopSchema.parse({ offset: 0, color: '#000000', opacity: 1.5 })).toThrow();
  });
});

describe('document round-trip with gradient stops', () => {
  it('preserves a multi-stop gradient through validateDocument', () => {
    const gradient: TextGradient = {
      enabled: true,
      angle: 90,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.3, color: '#00ff00', opacity: 0.8 },
        { offset: 1, color: '#0000ff' },
      ],
    };
    const layer = createLayer('text', { id: randomUUID(), gradient });
    const document = createDocument({ id: randomUUID(), now: '2026-01-01T00:00:00.000Z' });
    document.pages[0]!.layers[layer.id] = layer;
    document.pages[0]!.layerOrder.push(layer.id);

    const validated = validateDocument(document);

    expect(validated.pages[0]!.layers[layer.id]).toMatchObject({ gradient });
  });

  it('migrates a legacy 2-color gradient embedded in a saved document', () => {
    const document = createDocument({ id: randomUUID(), now: '2026-01-01T00:00:00.000Z' });
    const layer = createLayer('text', { id: randomUUID() });
    document.pages[0]!.layers[layer.id] = layer;
    document.pages[0]!.layerOrder.push(layer.id);

    const rawWithLegacyGradient = {
      ...document,
      pages: document.pages.map((page) => ({
        ...page,
        layers: {
          ...page.layers,
          [layer.id]: {
            ...page.layers[layer.id],
            gradient: { enabled: true, angle: 12, from: '#123456', to: '#abcdef' },
          },
        },
      })),
    };

    const validated = validateDocument(rawWithLegacyGradient);

    expect(validated.pages[0]!.layers[layer.id]).toMatchObject({
      gradient: {
        enabled: true,
        angle: 12,
        stops: [
          { offset: 0, color: '#123456' },
          { offset: 1, color: '#abcdef' },
        ],
      },
    });
  });
});
