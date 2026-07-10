import type { DocumentV1, Layer, TextLayer } from '@layer-studio/core';

export type AssetResolver = (assetId: string) => string | Promise<string>;

const escapeXml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;');

function rotationTransform(layer: Layer): string {
  if (layer.rotation === 0) return '';
  const centerX = layer.x + layer.width / 2;
  const centerY = layer.y + layer.height / 2;
  return ` transform="rotate(${layer.rotation} ${centerX} ${centerY})"`;
}

function textAnchor(layer: TextLayer): { x: number; anchor: 'start' | 'middle' | 'end' } {
  if (layer.textAlign === 'center') return { x: layer.x + layer.width / 2, anchor: 'middle' };
  if (layer.textAlign === 'right') return { x: layer.x + layer.width, anchor: 'end' };
  return { x: layer.x, anchor: 'start' };
}

function renderText(layer: TextLayer): string {
  const { x, anchor } = textAnchor(layer);
  const lines = layer.text.split('\n');
  const spans = lines.map((line, index) => {
    const dy = index === 0 ? 0 : layer.fontSize * layer.lineHeight;
    return `<tspan x="${x}" dy="${dy}">${escapeXml(line || ' ')}</tspan>`;
  }).join('');
  return `<text x="${x}" y="${layer.y + layer.fontSize}" text-anchor="${anchor}" font-family="${escapeXml(layer.fontFamily)}" font-size="${layer.fontSize}" font-weight="${layer.fontWeight}" letter-spacing="${layer.letterSpacing}" fill="${escapeXml(layer.fill)}"${rotationTransform(layer)} opacity="${layer.opacity}" xml:space="preserve">${spans}</text>`;
}

async function renderLayer(layer: Layer, resolveAsset?: AssetResolver): Promise<string> {
  if (!layer.visible) return '';
  const common = `${rotationTransform(layer)} opacity="${layer.opacity}"`;
  switch (layer.type) {
    case 'text':
      return renderText(layer);
    case 'rectangle':
      return `<rect x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" rx="${Math.min(layer.cornerRadius, layer.width / 2, layer.height / 2)}" fill="${escapeXml(layer.fill)}" stroke="${escapeXml(layer.stroke)}" stroke-width="${layer.strokeWidth}"${common}/>`;
    case 'ellipse':
      return `<ellipse cx="${layer.x + layer.width / 2}" cy="${layer.y + layer.height / 2}" rx="${layer.width / 2}" ry="${layer.height / 2}" fill="${escapeXml(layer.fill)}" stroke="${escapeXml(layer.stroke)}" stroke-width="${layer.strokeWidth}"${common}/>`;
    case 'line':
      return `<line x1="${layer.x}" y1="${layer.y}" x2="${layer.x + layer.width}" y2="${layer.y + layer.height}" stroke="${escapeXml(layer.stroke)}" stroke-width="${layer.strokeWidth}" stroke-linecap="round"${common}/>`;
    case 'image': {
      const href = resolveAsset ? await resolveAsset(layer.assetId) : '';
      return `<image x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" href="${escapeXml(href)}" preserveAspectRatio="${layer.preserveAspectRatio ? 'xMidYMid meet' : 'none'}"${common}/>`;
    }
  }
}

export async function renderDocumentToSvg(document: DocumentV1, resolveAsset?: AssetResolver): Promise<string> {
  const layers = await Promise.all(document.layerOrder.map(async (id) => {
    const layer = document.layers[id];
    return layer ? renderLayer(layer, resolveAsset) : '';
  }));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${document.canvas.width}" height="${document.canvas.height}" viewBox="0 0 ${document.canvas.width} ${document.canvas.height}" role="img" aria-label="${escapeXml(document.name)}">`,
    '<style>text{font-kerning:normal;text-rendering:geometricPrecision}</style>',
    `<rect width="100%" height="100%" fill="${escapeXml(document.canvas.background)}"/>`,
    ...layers,
    '</svg>',
  ].join('');
}
