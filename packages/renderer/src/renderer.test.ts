import { describe, expect, it } from 'vitest';
import { applyCommandBatch, createDocument, createLayer } from '@layer-studio/core';
import { renderDocumentToSvg } from './index.js';

describe('renderDocumentToSvg', () => {
  it('renders ordered visible layers and escapes content', async () => {
    const rectangle = createLayer('rectangle', { name: '背景', x: 10, y: 20, width: 100, height: 80 });
    const text = createLayer('text', { text: '<Hello & Studio>', x: 40, y: 60 });
    const hidden = createLayer('ellipse', { visible: false });
    const document = applyCommandBatch(createDocument({ width: 640, height: 480 }), [
      { type: 'layer.create', layer: rectangle },
      { type: 'layer.create', layer: text },
      { type: 'layer.create', layer: hidden },
    ]);

    const svg = await renderDocumentToSvg(document);
    expect(svg).toContain('viewBox="0 0 640 480"');
    expect(svg).toContain('&lt;Hello &amp; Studio&gt;');
    expect(svg.indexOf('<rect x="10"')).toBeLessThan(svg.indexOf('<text'));
    expect(svg).not.toContain('<ellipse');
  });

  it('clips to a shape base with <clipPath> and to an image base with an alpha <mask>', async () => {
    const shapeBase = createLayer('ellipse', { x: 0, y: 0, width: 100, height: 100 });
    const clippedByShape = createLayer('rectangle', { x: 10, y: 10, width: 50, height: 50, clipToBelow: true });
    const asset = {
      id: '5e0f2b52-0f3a-4dfc-9d1c-3a4a4d3f2b10',
      sha256: 'a'.repeat(64),
      mimeType: 'image/png' as const,
      width: 120,
      height: 120,
      size: 1024,
      name: 'base.png',
    };
    const imageBase = createLayer('image', { assetId: asset.id, x: 200, y: 200, width: 120, height: 120 });
    const clippedByImage = createLayer('rectangle', { x: 210, y: 210, width: 50, height: 50, clipToBelow: true });
    const document = applyCommandBatch(createDocument({ width: 640, height: 480 }), [
      { type: 'layer.create', layer: shapeBase },
      { type: 'layer.create', layer: clippedByShape },
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: imageBase },
      { type: 'layer.create', layer: clippedByImage },
    ]);

    const svg = await renderDocumentToSvg(document, () => 'data:image/png;base64,xyz');

    // 図形ベース → clipPath
    expect(svg).toContain(`<clipPath id="ls-clip-${shapeBase.id}">`);
    expect(svg).toContain(`<g clip-path="url(#ls-clip-${shapeBase.id})">`);
    // 画像ベース → 不透明ピクセルの形で抜くアルファマスク
    expect(svg).toContain(`<mask id="ls-clip-${imageBase.id}" mask-type="alpha" maskUnits="userSpaceOnUse">`);
    expect(svg).toContain(`<g mask="url(#ls-clip-${imageBase.id})">`);
    expect(svg).toMatch(new RegExp(`<mask id="ls-clip-${imageBase.id}"[^>]*><image x="200" y="200" width="120" height="120" href="data:image/png;base64,xyz"`));
  });

  it('applies image adjustments as an sRGB feColorMatrix filter', async () => {
    const asset = {
      id: '5e0f2b52-0f3a-4dfc-9d1c-3a4a4d3f2b10',
      sha256: 'a'.repeat(64),
      mimeType: 'image/png' as const,
      width: 120,
      height: 120,
      size: 1024,
      name: 'photo.png',
    };
    const plain = createLayer('image', { assetId: asset.id, x: 0, y: 0, width: 120, height: 120 });
    const retouched = createLayer('image', {
      assetId: asset.id, x: 200, y: 0, width: 120, height: 120,
      adjustments: { brightness: 40, temperature: -30 },
    });
    const document = applyCommandBatch(createDocument({ width: 640, height: 480 }), [
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: plain },
      { type: 'layer.create', layer: retouched },
    ]);

    const svg = await renderDocumentToSvg(document, () => 'data:image/png;base64,xyz');

    expect(svg).toContain(`<filter id="ls-adj-${retouched.id}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix"`);
    expect(svg).toContain(`filter="url(#ls-adj-${retouched.id})"`);
    // 無補正の画像にはフィルタを付けない
    expect(svg).not.toContain(`ls-adj-${plain.id}`);
  });

  it('renders a non-destructive cover crop from shared focal-point math', async () => {
    const asset = {
      id: '5e0f2b52-0f3a-4dfc-9d1c-3a4a4d3f2b10',
      sha256: 'c'.repeat(64),
      mimeType: 'image/png' as const,
      width: 1600,
      height: 900,
      size: 2048,
      name: 'wide.png',
    };
    const image = createLayer('image', {
      assetId: asset.id,
      x: 30,
      y: 40,
      width: 400,
      height: 400,
      crop: { focalX: 1, focalY: 0.5, zoom: 1 },
    });
    const document = applyCommandBatch(createDocument(), [
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: image },
    ]);

    const svg = await renderDocumentToSvg(document, () => 'data:image/png;base64,crop');

    expect(svg).toContain('<svg x="30" y="40" width="400" height="400" viewBox="700 0 900 900"');
    expect(svg).toContain('<image x="0" y="0" width="1600" height="900" href="data:image/png;base64,crop" preserveAspectRatio="none"');
  });

  it('renders a sticker outline from transparent image alpha outside the image frame', async () => {
    const asset = {
      id: '5e0f2b52-0f3a-4dfc-9d1c-3a4a4d3f2b10',
      sha256: 'd'.repeat(64),
      mimeType: 'image/png' as const,
      width: 400,
      height: 400,
      size: 1024,
      name: 'cutout.png',
    };
    const image = createLayer('image', {
      assetId: asset.id,
      x: 50,
      y: 60,
      width: 240,
      height: 240,
      outline: { enabled: true, color: '#ffffff', width: 14 },
    });
    const document = applyCommandBatch(createDocument(), [
      { type: 'asset.attach', asset },
      { type: 'layer.create', layer: image },
    ]);
    const svg = await renderDocumentToSvg(document, () => 'data:image/png;base64,outline');

    expect(svg).toContain(`<filter id="ls-outline-${image.id}" filterUnits="userSpaceOnUse"`);
    expect(svg).toContain('<feMorphology in="SourceAlpha" operator="dilate" radius="14"');
    expect(svg).toContain('<feFlood flood-color="#ffffff"');
    expect(svg).toContain(`filter="url(#ls-outline-${image.id})"`);
  });

  it('renders common drop shadows and blend modes for non-text layers', async () => {
    const rectangle = createLayer('rectangle', {
      x: 40,
      y: 50,
      width: 180,
      height: 90,
      rotation: 12,
      blendMode: 'multiply',
      dropShadow: { enabled: true, color: '#123456', offsetX: 9, offsetY: 11, blur: 14, opacity: 0.42 },
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: rectangle }]);

    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain(`<filter id="ls-shadow-${rectangle.id}" filterUnits="userSpaceOnUse"`);
    expect(svg).toContain('<feGaussianBlur in="SourceAlpha" stdDeviation="7"');
    expect(svg).toContain('<feOffset in="ls-shadow-blur" dx="9" dy="11"');
    expect(svg).toContain('<feFlood flood-color="#123456" flood-opacity="0.42"');
    expect(svg).toContain(`filter="url(#ls-shadow-${rectangle.id})"`);
    expect(svg).toContain('style="mix-blend-mode:multiply"');
  });

  it('keeps the text-specific shadow and applies the common blend mode', async () => {
    const text = createLayer('text', {
      text: '共通エフェクト',
      blendMode: 'overlay',
      dropShadow: { enabled: true, color: '#000000', offsetX: 4, offsetY: 5, blur: 8, opacity: 0.5 },
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: text }]);

    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain(`id="ls-ds-${text.id}"`);
    expect(svg).not.toContain(`id="ls-shadow-${text.id}"`);
    expect(svg).toContain('style="mix-blend-mode:overlay"');
  });

  it('renders per-character fill and weight only on the main text fill', async () => {
    const text = createLayer('text', {
      text: 'この夏',
      fill: '#001b52',
      charStyles: { 2: { fill: '#ef5b3f', fontWeight: 800 } },
      dropShadow: { enabled: true, color: '#000000', offsetX: 2, offsetY: 3, blur: 4, opacity: 0.4 },
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: text }]);
    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain('<tspan fill="#ef5b3f" font-weight="800">夏</tspan>');
    expect(svg.match(/fill="#ef5b3f"/g)).toHaveLength(1);
    expect(svg).toContain(`id="ls-ds-${text.id}"`);
  });

  it('matches Fabric Textbox baseline and multiline advance', async () => {
    const text = createLayer('text', {
      text: '一行目\n二行目',
      x: 40,
      y: 50,
      fontSize: 100,
      lineHeight: 1.2,
    });
    const document = applyCommandBatch(createDocument(), [{ type: 'layer.create', layer: text }]);
    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain('y="137.914"');
    expect(svg).toContain('<tspan x="40" dy="135.6">二行目</tspan>');
  });

  it('renders scalable freeform paths and uses their stroke as an alpha mask', async () => {
    const base = createLayer('path', {
      x: 20,
      y: 30,
      width: 200,
      height: 100,
      rotation: 8,
      path: [['M', 10, 10], ['Q', 60, 50, 110, 90], ['C', 130, 90, 180, 10, 210, 10]],
      pathBounds: { x: 10, y: 10, width: 200, height: 80 },
      fill: '#f0c040',
      fillRule: 'evenodd',
      stroke: '#0b4a88',
      strokeWidth: 14,
      blendMode: 'multiply',
    });
    const clipped = createLayer('rectangle', { x: 0, y: 0, width: 300, height: 200, clipToBelow: true });
    const document = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: base },
      { type: 'layer.create', layer: clipped },
    ]);
    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain('d="M 10 10 Q 60 50 110 90 C 130 90 180 10 210 10"');
    expect(svg).toContain('transform="translate(20 30) scale(1 1.25) translate(-10 -10)"');
    expect(svg).toContain('vector-effect="non-scaling-stroke"');
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain('style="mix-blend-mode:multiply"');
    expect(svg).toContain(`<mask id="ls-clip-${base.id}" mask-type="alpha"`);
    expect(svg).toContain(`<g mask="url(#ls-clip-${base.id})">`);
  });

  it('renders a multi-stop text gradient with per-stop opacity, sorted by offset', async () => {
    const text = createLayer('text', {
      text: 'Grad',
      x: 0,
      y: 0,
      gradient: {
        enabled: true,
        angle: 45,
        // わざと offset を昇順以外の順で渡し、ソートされることを検証する
        stops: [
          { offset: 1, color: '#0000ff' },
          { offset: 0, color: '#ff0000', opacity: 0.5 },
          { offset: 0.5, color: '#00ff00', opacity: 0.25 },
        ],
      },
    });
    const document = applyCommandBatch(createDocument(), [
      { type: 'layer.create', layer: text },
    ]);

    const svg = await renderDocumentToSvg(document);

    expect(svg).toContain(`<linearGradient id="ls-grad-${text.id}"`);
    const stopOrder = [
      '<stop offset="0" stop-color="#ff0000" stop-opacity="0.5"/>',
      '<stop offset="0.5" stop-color="#00ff00" stop-opacity="0.25"/>',
      '<stop offset="1" stop-color="#0000ff"/>',
    ];
    let searchFrom = 0;
    for (const stop of stopOrder) {
      const index = svg.indexOf(stop, searchFrom);
      expect(index).toBeGreaterThanOrEqual(0);
      searchFrom = index + stop.length;
    }
  });
});
