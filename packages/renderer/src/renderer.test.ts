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
});
