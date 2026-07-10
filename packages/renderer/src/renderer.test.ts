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
});
