import { hasImageAdjustments, imageAdjustmentsMatrix, shapePoints, type DesignPage, type DocumentV1, type Layer, type ShapeLayer, type TextLayer } from '@layer-studio/core';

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

type PaintPass = { fill: string; stroke?: { color: string; width: number } | undefined };

/** One <text> body (or vertical column group) with the given paint. Shared by every style pass. */
function textBody(layer: TextLayer, paint: PaintPass): string {
  const strokeAttrs = paint.stroke
    ? ` stroke="${escapeXml(paint.stroke.color)}" stroke-width="${paint.stroke.width}" stroke-linejoin="round" stroke-linecap="round"`
    : '';
  const fontAttrs = `font-family="${escapeXml(layer.fontFamily)}" font-size="${layer.fontSize}" font-weight="${layer.fontWeight}"`;

  const kernAt = (globalIndex: number) => layer.kerning?.[String(globalIndex)] ?? 0;

  if (layer.writingMode === 'vertical') {
    const columns = layer.text.split('\n');
    const columnAdvance = layer.fontSize * layer.lineHeight;
    const align = layer.verticalAlign ?? 'top';
    let globalBase = 0;
    const texts = columns.map((column, index) => {
      const chars = Array.from(column);
      const sizes = chars.map((_, charIndex) => layer.charSizes?.[String(globalBase + charIndex)] ?? layer.fontSize);
      const advances = sizes.map((size) => size + layer.letterSpacing);
      const gaps = chars.map((_, charIndex) => (charIndex === 0 ? 0 : kernAt(globalBase + charIndex - 1)));
      const contentHeight = chars.length
        ? advances.reduce((sum, value) => sum + value, 0) + gaps.reduce((sum, value) => sum + value, 0)
        : layer.fontSize + layer.letterSpacing;
      const startY = align === 'center'
        ? layer.y + (layer.height - contentHeight) / 2
        : align === 'bottom'
          ? layer.y + layer.height - contentHeight
          : layer.y;
      const centerX = layer.x + layer.width - columnAdvance * index - columnAdvance / 2;
      let cursorY = startY;
      const spans = chars.map((char, charIndex) => {
        cursorY += gaps[charIndex]!;
        const centerY = cursorY + advances[charIndex]! / 2;
        cursorY += advances[charIndex]!;
        const sizeAttr = sizes[charIndex] !== layer.fontSize ? ` font-size="${sizes[charIndex]}"` : '';
        return `<tspan x="${centerX}" y="${centerY}"${sizeAttr}>${escapeXml(char)}</tspan>`;
      }).join('');
      globalBase += chars.length + 1;
      return `<text text-anchor="middle" dominant-baseline="central" ${fontAttrs} fill="${escapeXml(paint.fill)}"${strokeAttrs} xml:space="preserve">${spans || ' '}</text>`;
    });
    return `<g>${texts.join('')}</g>`;
  }

  const { x, anchor } = textAnchor(layer);
  const lines = layer.text.split('\n');
  const hasPerChar = Boolean(
    (layer.kerning && Object.keys(layer.kerning).length) || (layer.charSizes && Object.keys(layer.charSizes).length),
  );
  let globalBase = 0;
  const spans = lines.map((line, index) => {
    const dy = index === 0 ? 0 : layer.fontSize * layer.lineHeight;
    const chars = Array.from(line);
    if (!hasPerChar) {
      globalBase += chars.length + 1;
      return `<tspan x="${x}" dy="${dy}">${escapeXml(line || ' ')}</tspan>`;
    }
    // 文字単位のカーニング/サイズがある行は 1 文字ずつ tspan を並べる
    const charSpans = chars.map((char, charIndex) => {
      const globalIndex = globalBase + charIndex;
      const kern = charIndex === 0 ? 0 : kernAt(globalIndex - 1);
      const size = layer.charSizes?.[String(globalIndex)];
      const positionAttrs = charIndex === 0 ? ` x="${x}" dy="${dy}"` : (kern ? ` dx="${kern}"` : '');
      const sizeAttr = size ? ` font-size="${size}"` : '';
      return `<tspan${positionAttrs}${sizeAttr}>${escapeXml(char)}</tspan>`;
    }).join('');
    globalBase += chars.length + 1;
    return charSpans || `<tspan x="${x}" dy="${dy}"> </tspan>`;
  }).join('');
  return `<text x="${x}" y="${layer.y + layer.fontSize}" text-anchor="${anchor}" ${fontAttrs} letter-spacing="${layer.letterSpacing}" fill="${escapeXml(paint.fill)}"${strokeAttrs} xml:space="preserve">${spans}</text>`;
}

/** shape レイヤーの points をキャンバス座標系の SVG points 属性値へ変換する */
function shapePointsAttr(layer: ShapeLayer): string {
  return shapePoints(layer.shape, layer.width, layer.height, { pointCount: layer.pointCount, innerRatio: layer.innerRatio })
    .map((point) => `${layer.x + point.x},${layer.y + point.y}`)
    .join(' ');
}

function gradientCoords(angle: number) {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.cos(radians) / 2;
  const dy = Math.sin(radians) / 2;
  return { x1: 0.5 - dx, y1: 0.5 - dy, x2: 0.5 + dx, y2: 0.5 + dy };
}

function renderText(layer: TextLayer): string {
  const defs: string[] = [];
  const passes: string[] = [];
  const widestStroke = [...(layer.strokes ?? [])].sort((a, b) => b.width - a.width)[0];
  const silhouetteStroke = (color: string) => (widestStroke && widestStroke.width > 0
    ? { color, width: widestStroke.width * 2 }
    : undefined);

  if (layer.dropShadow?.enabled) {
    const shadow = layer.dropShadow;
    const filterId = `ls-ds-${layer.id}`;
    defs.push(`<filter id="${filterId}" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="${shadow.blur / 2}"/></filter>`);
    passes.push(`<g transform="translate(${shadow.offsetX} ${shadow.offsetY})" opacity="${shadow.opacity}" filter="url(#${filterId})">${textBody(layer, { fill: shadow.color, stroke: silhouetteStroke(shadow.color) })}</g>`);
  }

  if (layer.outerGlow?.enabled) {
    const glow = layer.outerGlow;
    const filterId = `ls-og-${layer.id}`;
    defs.push(`<filter id="${filterId}" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="${Math.max(glow.blur, .5) / 2}"/></filter>`);
    const fatten = { color: glow.color, width: (widestStroke?.width ?? 0) * 2 + Math.max(2, glow.blur / 3) };
    passes.push(`<g opacity="${glow.opacity}" filter="url(#${filterId})">${textBody(layer, { fill: glow.color, stroke: fatten })}</g>`);
  }

  for (const stroke of [...(layer.strokes ?? [])].filter((item) => item.width > 0).sort((a, b) => b.width - a.width)) {
    passes.push(textBody(layer, { fill: 'none', stroke: { color: stroke.color, width: stroke.width * 2 } }));
  }

  let fill = layer.fill;
  if (layer.gradient?.enabled) {
    const gradientId = `ls-grad-${layer.id}`;
    const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
    defs.push(`<linearGradient id="${gradientId}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${escapeXml(layer.gradient.from)}"/><stop offset="1" stop-color="${escapeXml(layer.gradient.to)}"/></linearGradient>`);
    fill = `url(#${gradientId})`;
  }
  passes.push(textBody(layer, { fill }));

  const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
  return `${defsMarkup}<g${rotationTransform(layer)} opacity="${layer.opacity}">${passes.join('')}</g>`;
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
    case 'line': {
      const y1 = layer.flipY ? layer.y + layer.height : layer.y;
      const y2 = layer.flipY ? layer.y : layer.y + layer.height;
      return `<line x1="${layer.x}" y1="${y1}" x2="${layer.x + layer.width}" y2="${y2}" stroke="${escapeXml(layer.stroke)}" stroke-width="${layer.strokeWidth}" stroke-linecap="round"${common}/>`;
    }
    case 'image': {
      const href = resolveAsset ? await resolveAsset(layer.assetId) : '';
      // レタッチはキャンバス（fabric ColorMatrix）と同一の行列を sRGB 補間で適用し、見た目を一致させる
      const adjusted = hasImageAdjustments(layer.adjustments);
      const filterDef = adjusted
        ? `<defs><filter id="ls-adj-${layer.id}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${imageAdjustmentsMatrix(layer.adjustments!).map((value) => Math.round(value * 10_000) / 10_000).join(' ')}"/></filter></defs>`
        : '';
      const filterAttr = adjusted ? ` filter="url(#ls-adj-${layer.id})"` : '';
      return `${filterDef}<image x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" href="${escapeXml(href)}" preserveAspectRatio="${layer.preserveAspectRatio ? 'xMidYMid meet' : 'none'}"${filterAttr}${common}/>`;
    }
    case 'shape':
      return `<polygon points="${shapePointsAttr(layer)}" fill="${escapeXml(layer.fill)}" stroke="${escapeXml(layer.stroke)}" stroke-width="${layer.strokeWidth}" stroke-linejoin="round"${common}/>`;
  }
}

/** Geometry of a layer used as a clipping-mask base (Photoshop-style). */
function clipShape(layer: Layer): string {
  const transform = rotationTransform(layer);
  switch (layer.type) {
    case 'rectangle':
      return `<rect x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" rx="${Math.min(layer.cornerRadius, layer.width / 2, layer.height / 2)}"${transform}/>`;
    case 'ellipse':
      return `<ellipse cx="${layer.x + layer.width / 2}" cy="${layer.y + layer.height / 2}" rx="${layer.width / 2}" ry="${layer.height / 2}"${transform}/>`;
    case 'text':
      return `<g${transform}>${textBody(layer, { fill: '#fff' })}</g>`;
    case 'shape':
      return `<polygon points="${shapePointsAttr(layer)}"${transform}/>`;
    default:
      // 線はバウンディングボックスで近似する（画像は clipDefFor でアルファマスクになる）
      return `<rect x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}"${transform}/>`;
  }
}

type ClipDef = { def: string; attribute: 'clip-path' | 'mask' };

/**
 * ベースレイヤーの clip/mask 定義。画像は Photoshop 同様、不透明ピクセルの形で抜くため
 * <mask mask-type="alpha"> を使う（librsvg・主要ブラウザ対応）。それ以外は <clipPath>。
 */
async function clipDefFor(base: Layer, clipId: string, resolveAsset?: AssetResolver): Promise<ClipDef> {
  if (base.type === 'image') {
    const href = resolveAsset ? await resolveAsset(base.assetId) : '';
    const image = `<image x="${base.x}" y="${base.y}" width="${base.width}" height="${base.height}" href="${escapeXml(href)}" preserveAspectRatio="${base.preserveAspectRatio ? 'xMidYMid meet' : 'none'}"${rotationTransform(base)}/>`;
    return { def: `<mask id="${clipId}" mask-type="alpha" maskUnits="userSpaceOnUse">${image}</mask>`, attribute: 'mask' };
  }
  return { def: `<clipPath id="${clipId}">${clipShape(base)}</clipPath>`, attribute: 'clip-path' };
}

/** Photoshop semantics: a clipped layer clips to the nearest non-clipped layer below it. */
export function clipBaseFor(page: DesignPage, layerId: string): Layer | undefined {
  const index = page.layerOrder.indexOf(layerId);
  if (index <= 0) return undefined;
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = page.layers[page.layerOrder[cursor]!];
    if (!candidate) continue;
    if (!candidate.clipToBelow) return candidate;
  }
  return undefined;
}

export async function renderDocumentToSvg(document: DocumentV1, resolveAsset?: AssetResolver, pageId?: string): Promise<string> {
  const page: DesignPage | undefined = pageId ? document.pages.find((candidate) => candidate.id === pageId) : document.pages[0];
  if (!page) throw new Error(`Page not found: ${pageId ?? 'first'}`);

  // クリップに使われるベースを先に集めて定義を作る（Promise.all 内での重複生成を避ける）
  const usedBases = new Map<string, Layer>();
  for (const id of page.layerOrder) {
    if (!page.layers[id]?.clipToBelow) continue;
    const base = clipBaseFor(page, id);
    if (base) usedBases.set(base.id, base);
  }
  const clipDefs = new Map<string, ClipDef>();
  for (const base of usedBases.values()) {
    clipDefs.set(base.id, await clipDefFor(base, `ls-clip-${base.id}`, resolveAsset));
  }

  const layers = await Promise.all(page.layerOrder.map(async (id) => {
    const layer = page.layers[id];
    if (!layer) return '';
    const markup = await renderLayer(layer, resolveAsset);
    if (!markup || !layer.clipToBelow) return markup;
    const base = clipBaseFor(page, id);
    const clip = base ? clipDefs.get(base.id) : undefined;
    if (!base || !clip) return markup;
    return `<g ${clip.attribute}="url(#ls-clip-${base.id})">${markup}</g>`;
  }));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${page.canvas.width}" height="${page.canvas.height}" viewBox="0 0 ${page.canvas.width} ${page.canvas.height}" role="img" aria-label="${escapeXml(`${document.name} ${page.name}`)}">`,
    '<style>text{font-kerning:normal;text-rendering:geometricPrecision}</style>',
    clipDefs.size ? `<defs>${[...clipDefs.values()].map((clip) => clip.def).join('')}</defs>` : '',
    `<rect width="100%" height="100%" fill="${escapeXml(page.canvas.background)}"/>`,
    ...layers,
    '</svg>',
  ].join('');
}
