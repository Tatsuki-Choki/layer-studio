import { describe, expect, it } from 'vitest';
import { planPsdImport, type PsdPixels, type PsdRoot } from './psd.js';

function pixels(width: number, height: number): PsdPixels {
  return { width, height, data: new Uint8Array(width * height * 4).fill(255) };
}

describe('planPsdImport (Phase 1)', () => {
  it('converts raster layers bottom-to-top with bounds, opacity, and visibility', () => {
    const psd: PsdRoot = {
      width: 1080,
      height: 1080,
      imageData: pixels(1080, 1080),
      children: [
        { name: '背景', left: 0, top: 0, right: 1080, bottom: 1080, imageData: pixels(1080, 1080) },
        { name: '写真', left: 100, top: 200, right: 500, bottom: 600, opacity: 0.5, imageData: pixels(400, 400) },
        { name: '非表示', left: 0, top: 0, right: 10, bottom: 10, hidden: true, imageData: pixels(10, 10) },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.canvas).toEqual({ width: 1080, height: 1080 });
    expect(plan.layers.map((layer) => layer.name)).toEqual(['背景', '写真', '非表示']);
    expect(plan.layers[1]).toMatchObject({ x: 100, y: 200, width: 400, height: 400, opacity: 0.5, visible: true });
    expect(plan.layers[2]!.visible).toBe(false);
    expect(plan.reference).not.toBeNull();
  });

  it('flattens nested groups into the top-level group and multiplies group opacity', () => {
    const psd: PsdRoot = {
      width: 100,
      height: 100,
      children: [
        {
          name: '親',
          opacity: 0.5,
          children: [
            { name: 'A', left: 0, top: 0, right: 10, bottom: 10, imageData: pixels(10, 10) },
            {
              name: '子',
              children: [{ name: 'B', left: 0, top: 0, right: 10, bottom: 10, opacity: 0.5, imageData: pixels(10, 10) }],
            },
          ],
        },
        { name: '単独', left: 0, top: 0, right: 10, bottom: 10, imageData: pixels(10, 10) },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.layers.map((layer) => layer.name)).toEqual(['親/A', '親/子/B', '単独']);
    const [a, b, solo] = plan.layers;
    expect(a!.groupKey).not.toBeNull();
    expect(b!.groupKey).toBe(a!.groupKey);
    expect(solo!.groupKey).toBeNull();
    expect(a!.opacity).toBeCloseTo(0.5);
    expect(b!.opacity).toBeCloseTo(0.25);
    expect(plan.warnings.some((warning) => warning.includes('ネストしたグループ'))).toBe(true);
  });

  it('maps clipping and blend modes, and clears clipping on the bottom layer', () => {
    const psd: PsdRoot = {
      width: 100,
      height: 100,
      children: [
        { name: '底', left: 0, top: 0, right: 10, bottom: 10, clipping: true, imageData: pixels(10, 10) },
        { name: '乗算', left: 0, top: 0, right: 10, bottom: 10, blendMode: 'multiply', imageData: pixels(10, 10) },
        { name: '特殊', left: 0, top: 0, right: 10, bottom: 10, blendMode: 'difference', clipping: true, imageData: pixels(10, 10) },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.layers[0]!.clipToBelow).toBe(false);
    expect(plan.layers[1]!.blendMode).toBe('multiply');
    expect(plan.layers[2]).toMatchObject({ blendMode: 'normal', clipToBelow: true });
    expect(plan.warnings.some((warning) => warning.includes('difference'))).toBe(true);
    expect(plan.warnings.some((warning) => warning.includes('クリッピングを解除'))).toBe(true);
  });

  it('skips adjustment/empty layers with warnings and drops single-member groups', () => {
    const psd: PsdRoot = {
      width: 100,
      height: 100,
      children: [
        {
          name: 'G',
          children: [
            { name: '空' },
            { name: '調整', adjustment: { type: 'brightness' } },
            { name: '実体', left: 0, top: 0, right: 10, bottom: 10, imageData: pixels(10, 10) },
          ],
        },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.layers).toHaveLength(1);
    expect(plan.layers[0]!.groupKey).toBeNull();
    expect(plan.warnings.some((warning) => warning.includes('空のレイヤー'))).toBe(true);
    expect(plan.warnings.some((warning) => warning.includes('調整レイヤー'))).toBe(true);
  });

  it('falls back to the composite image when no layers are importable', () => {
    const plan = planPsdImport({ width: 50, height: 60, imageData: pixels(50, 60) });
    expect(plan.layers).toHaveLength(1);
    expect(plan.layers[0]).toMatchObject({ name: '統合画像', width: 50, height: 60 });
  });

  it('rejects oversized canvases and unreadable PSDs', () => {
    expect(() => planPsdImport({ width: 40_000, height: 100, imageData: pixels(1, 1) })).toThrow(/大きすぎます/);
    expect(() => planPsdImport({ width: 100, height: 100 })).toThrow(/見つかりません/);
  });
});
