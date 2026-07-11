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

  it('converts point text with transform scale, font mapping, and effects natively', () => {
    const psd: PsdRoot = {
      width: 1280,
      height: 720,
      children: [
        {
          name: 'テスト',
          left: 186, top: 220, right: 1039, bottom: 500,
          imageData: pixels(853, 280),
          text: {
            text: 'テスト',
            transform: [6.02, 0, 0, 6.02, 620.8, 470.3],
            style: { font: { name: 'HiraginoSans-W9' }, fontSize: 50, fillColor: { r: 255, g: 255, b: 255 }, tracking: 100 },
            paragraphStyle: { justification: 'center', autoLeading: 1.2 },
            warp: { style: 'warpNone' },
          },
          effects: {
            dropShadow: [{ enabled: true, angle: 120, distance: { units: 'Pixels', value: 10 }, size: { units: 'Pixels', value: 6 }, color: { r: 0, g: 0, b: 0 }, opacity: 0.5 }],
            stroke: [{ enabled: true, size: { units: 'Pixels', value: 8 }, fillType: 'color', color: { r: 20, g: 21, b: 25 } }],
            bevel: { enabled: true },
          },
        },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.layers).toHaveLength(1);
    const layer = plan.layers[0]!;
    expect(layer.kind).toBe('text');
    if (layer.kind !== 'text') return;
    expect(layer).toMatchObject({
      text: 'テスト',
      fontFamily: 'Noto Sans JP',
      fontWeight: 900,
      textAlign: 'center',
      fill: '#ffffff',
      y: 220,
    });
    // 中央揃えを保ったまま幅に2割の余裕（フォント置換の字幅差で折り返さないように）
    expect(layer.width).toBe(853 + Math.round(853 * 0.2));
    expect(layer.x).toBeCloseTo(186 - Math.round(853 * 0.2) / 2, 0);
    expect(layer.fontSize).toBeCloseTo(301, 0);
    expect(layer.letterSpacing).toBeCloseTo(30.1, 1);
    expect(layer.strokes).toEqual([{ color: '#141519', width: 8 }]);
    expect(layer.shadow).toMatchObject({ color: '#000000', blur: 6, opacity: 0.5 });
    expect(layer.shadow!.offsetX).toBeCloseTo(5, 0);
    expect(layer.shadow!.offsetY).toBeCloseTo(8.66, 1);
    expect(plan.warnings.some((warning) => warning.includes('HiraginoSans-W9'))).toBe(true);
    expect(plan.warnings.some((warning) => warning.includes('ベベル'))).toBe(true);
  });

  it('maps serif fonts, leading, and rasterizes warp or rotated text', () => {
    const base = { left: 0, top: 0, right: 100, bottom: 40, imageData: pixels(100, 40) };
    const psd: PsdRoot = {
      width: 500,
      height: 500,
      children: [
        { name: '明朝', ...base, text: { text: '見出し', style: { font: { name: 'YuMincho-Demibold' }, fontSize: 40, leading: 60 } } },
        { name: 'ワープ', ...base, text: { text: 'curve', warp: { style: 'warpArc' } } },
        { name: '回転', ...base, text: { text: 'rot', transform: [0.7, 0.7, -0.7, 0.7, 0, 0] } },
      ],
    };
    const plan = planPsdImport(psd);
    const serif = plan.layers[0]!;
    expect(serif.kind).toBe('text');
    if (serif.kind === 'text') {
      expect(serif.fontFamily).toBe('Noto Serif JP');
      expect(serif.fontWeight).toBe(600);
      expect(serif.lineHeight).toBeCloseTo(1.5);
    }
    expect(plan.layers[1]!.kind).toBe('image');
    expect(plan.layers[2]!.kind).toBe('image');
    expect(plan.warnings.some((warning) => warning.includes('ワープテキスト'))).toBe(true);
    expect(plan.warnings.some((warning) => warning.includes('回転・変形'))).toBe(true);
  });

  it('converts rounded rectangles and ellipses with solid fill and stroke', () => {
    const psd: PsdRoot = {
      width: 400,
      height: 400,
      children: [
        {
          name: '角丸', left: 10, top: 10, right: 210, bottom: 110, imageData: pixels(200, 100),
          vectorOrigination: { keyDescriptorList: [{ keyOriginType: 2, keyOriginShapeBBox: { left: 10, top: 10, right: 210, bottom: 110 }, keyOriginRRectRadii: { topLeft: 16, topRight: 16, bottomLeft: 16, bottomRight: 16 } }] },
          vectorFill: { type: 'color', color: { r: 250, g: 204, b: 21 } },
          vectorStroke: { strokeEnabled: true, lineWidth: { units: 'Pixels', value: 4 }, content: { type: 'color', color: { r: 0, g: 0, b: 0 } } },
        },
        {
          name: '楕円', left: 50, top: 150, right: 150, bottom: 250, imageData: pixels(100, 100),
          vectorOrigination: { keyDescriptorList: [{ keyOriginType: 5, keyOriginShapeBBox: { left: 50, top: 150, right: 150, bottom: 250 } }] },
          vectorFill: { type: 'color', color: { r: 10, g: 20, b: 30 } },
        },
        {
          name: 'グラデ', left: 0, top: 0, right: 50, bottom: 50, imageData: pixels(50, 50),
          vectorOrigination: { keyDescriptorList: [{ keyOriginType: 1 }] },
          vectorFill: { type: 'pattern' },
        },
      ],
    };
    const plan = planPsdImport(psd);
    expect(plan.layers[0]).toMatchObject({ kind: 'rectangle', fill: '#facc15', cornerRadius: 16, stroke: '#000000', strokeWidth: 4, x: 10, y: 10, width: 200, height: 100 });
    expect(plan.layers[1]).toMatchObject({ kind: 'ellipse', fill: '#0a141e', strokeWidth: 0 });
    expect(plan.layers[2]!.kind).toBe('image');
    expect(plan.warnings.some((warning) => warning.includes('単色以外の塗り'))).toBe(true);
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
