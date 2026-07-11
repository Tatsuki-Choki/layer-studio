import {
  clipBaseFor,
  fontFamilyStack,
  gradientCoords,
  hasImageAdjustments,
  imageCoverCrop,
  imageAdjustmentsMatrix,
  shapePoints,
  splitGraphemes,
  textStylePasses,
  verticalTextLayout,
  type DesignPage,
  type DocumentV1,
  type AssetRef,
  type Layer,
  type PathLayer,
  type ShapeLayer,
  type TextLayer,
} from '@layer-studio/core';

export { clipBaseFor };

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

/** 回転後のレイヤーを含む軸平行バウンディングボックス。SVG フィルタ領域の算出に使う。 */
function rotatedLayerBounds(layer: Layer): { x: number; y: number; width: number; height: number } {
  const width = Math.max(layer.width, 1);
  const height = Math.max(layer.height, 1);
  if (layer.rotation === 0) return { x: layer.x, y: layer.y, width, height };
  const radians = layer.rotation * Math.PI / 180;
  const cosine = Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians));
  const rotatedWidth = width * cosine + height * sine;
  const rotatedHeight = width * sine + height * cosine;
  return {
    x: layer.x + (width - rotatedWidth) / 2,
    y: layer.y + (height - rotatedHeight) / 2,
    width: rotatedWidth,
    height: rotatedHeight,
  };
}

function layerStrokePadding(layer: Layer): number {
  if (layer.type === 'rectangle' || layer.type === 'ellipse' || layer.type === 'shape' || layer.type === 'line' || layer.type === 'path') {
    return layer.strokeWidth / 2;
  }
  return 0;
}

/**
 * 共通レイヤーエフェクト。テキストのシャドウだけは多重境界線を含む既存の専用描画を使い、
 * その他は同じ SVG フィルタで処理する。描画モードは全レイヤーで同じグループに適用する。
 */
function applyLayerEffects(layer: Layer, markup: string): string {
  if (!markup) return '';
  const shadow = layer.type === 'text' ? undefined : layer.dropShadow;
  const hasShadow = Boolean(shadow?.enabled);
  const blendMode = layer.blendMode ?? 'normal';
  if (!hasShadow && blendMode === 'normal') return markup;

  const definitions: string[] = [];
  const attributes: string[] = [];
  if (shadow?.enabled) {
    const filterId = `ls-shadow-${layer.id}`;
    const bounds = rotatedLayerBounds(layer);
    // 太い線・丸/角端もSourceGraphicごと切れないよう、線幅をフィルタ領域へ含める。
    const padding = layerStrokePadding(layer)
      + Math.max(4, shadow.blur * 3 + Math.abs(shadow.offsetX) + Math.abs(shadow.offsetY));
    definitions.push(
      `<filter id="${filterId}" filterUnits="userSpaceOnUse" x="${bounds.x - padding}" y="${bounds.y - padding}" width="${bounds.width + padding * 2}" height="${bounds.height + padding * 2}" color-interpolation-filters="sRGB">`
      + `<feGaussianBlur in="SourceAlpha" stdDeviation="${shadow.blur / 2}" result="ls-shadow-blur"/>`
      + `<feOffset in="ls-shadow-blur" dx="${shadow.offsetX}" dy="${shadow.offsetY}" result="ls-shadow-offset"/>`
      + `<feFlood flood-color="${escapeXml(shadow.color)}" flood-opacity="${shadow.opacity}" result="ls-shadow-color"/>`
      + '<feComposite in="ls-shadow-color" in2="ls-shadow-offset" operator="in" result="ls-shadow-painted"/>'
      + '<feMerge><feMergeNode in="ls-shadow-painted"/><feMergeNode in="SourceGraphic"/></feMerge>'
      + '</filter>',
    );
    attributes.push(`filter="url(#${filterId})"`);
  }
  if (blendMode !== 'normal') attributes.push(`style="mix-blend-mode:${blendMode}"`);
  return `${definitions.length ? `<defs>${definitions.join('')}</defs>` : ''}<g ${attributes.join(' ')}>${markup}</g>`;
}

function textAnchor(layer: TextLayer): { x: number; anchor: 'start' | 'middle' | 'end' } {
  if (layer.textAlign === 'center') return { x: layer.x + layer.width / 2, anchor: 'middle' };
  if (layer.textAlign === 'right') return { x: layer.x + layer.width, anchor: 'end' };
  return { x: layer.x, anchor: 'start' };
}

type PaintPass = {
  fill: string;
  stroke?: { color: string; width: number } | undefined;
  /** 本体塗りだけ文字単位の色を反映する。影・光彩・境界線は単色シルエットを保つ。 */
  useCharFills?: boolean;
};

// Fabric Textbox が内部で使う文字高係数。SVGも同じベースラインと行送りに揃える。
const FABRIC_FONT_SIZE_MULTIPLIER = 1.13;
const FABRIC_FONT_SIZE_FRACTION = 0.222;

function fabricTextBaseline(fontSize: number): number {
  return Math.round(fontSize * FABRIC_FONT_SIZE_MULTIPLIER * (1 - FABRIC_FONT_SIZE_FRACTION) * 1_000_000) / 1_000_000;
}

function fabricTextLineAdvance(fontSize: number, lineHeight: number): number {
  return Math.round(fontSize * FABRIC_FONT_SIZE_MULTIPLIER * lineHeight * 1_000_000) / 1_000_000;
}

/** One <text> body (or vertical column group) with the given paint. Shared by every style pass. */
function textBody(layer: TextLayer, paint: PaintPass): string {
  const strokeAttrs = paint.stroke
    ? ` stroke="${escapeXml(paint.stroke.color)}" stroke-width="${paint.stroke.width}" stroke-linejoin="round" stroke-linecap="round"`
    : '';
  const fontAttrs = `font-family="${escapeXml(fontFamilyStack(layer.fontFamily))}" font-size="${layer.fontSize}" font-weight="${layer.fontWeight}"`;

  const kernAt = (globalIndex: number) => layer.kerning?.[String(globalIndex)] ?? 0;

  if (layer.writingMode === 'vertical') {
    // グリフ配置は core の verticalTextLayout（fabric キャンバスと共有）に委譲する
    const spans = verticalTextLayout(layer, layer.width, layer.height).map((glyph) => {
      const sizeAttr = glyph.size !== layer.fontSize ? ` font-size="${glyph.size}"` : '';
      const charStyle = layer.charStyles?.[String(glyph.globalIndex)];
      const fillAttr = paint.useCharFills && charStyle?.fill ? ` fill="${escapeXml(charStyle.fill)}"` : '';
      const weightAttr = charStyle?.fontWeight && charStyle.fontWeight !== layer.fontWeight
        ? ` font-weight="${charStyle.fontWeight}"`
        : '';
      return `<tspan x="${layer.x + glyph.x}" y="${layer.y + glyph.y}"${sizeAttr}${fillAttr}${weightAttr}>${escapeXml(glyph.char)}</tspan>`;
    }).join('');
    return `<g><text text-anchor="middle" dominant-baseline="central" ${fontAttrs} fill="${escapeXml(paint.fill)}"${strokeAttrs} xml:space="preserve">${spans || ' '}</text></g>`;
  }

  const { x, anchor } = textAnchor(layer);
  const lines = layer.text.split('\n');
  const hasPerChar = Boolean(
    (layer.kerning && Object.keys(layer.kerning).length)
    || (layer.charSizes && Object.keys(layer.charSizes).length)
    || (layer.charStyles && Object.keys(layer.charStyles).length),
  );
  let globalBase = 0;
  const spans = lines.map((line, index) => {
    const dy = index === 0 ? 0 : fabricTextLineAdvance(layer.fontSize, layer.lineHeight);
    const chars = splitGraphemes(line);
    if (!hasPerChar) {
      globalBase += chars.length + 1;
      return `<tspan x="${x}" dy="${dy}">${escapeXml(line || ' ')}</tspan>`;
    }
    // 文字単位のカーニング/サイズがある行は 1 文字ずつ tspan を並べる
    const charSpans = chars.map((char, charIndex) => {
      const globalIndex = globalBase + charIndex;
      const kern = charIndex === 0 ? 0 : kernAt(globalIndex - 1);
      const size = layer.charSizes?.[String(globalIndex)];
      const charStyle = layer.charStyles?.[String(globalIndex)];
      const positionAttrs = charIndex === 0 ? ` x="${x}" dy="${dy}"` : (kern ? ` dx="${kern}"` : '');
      const sizeAttr = size ? ` font-size="${size}"` : '';
      const fillAttr = paint.useCharFills && charStyle?.fill ? ` fill="${escapeXml(charStyle.fill)}"` : '';
      const weightAttr = charStyle?.fontWeight && charStyle.fontWeight !== layer.fontWeight
        ? ` font-weight="${charStyle.fontWeight}"`
        : '';
      return `<tspan${positionAttrs}${sizeAttr}${fillAttr}${weightAttr}>${escapeXml(char)}</tspan>`;
    }).join('');
    globalBase += chars.length + 1;
    return charSpans || `<tspan x="${x}" dy="${dy}"> </tspan>`;
  }).join('');
  return `<text x="${x}" y="${layer.y + fabricTextBaseline(layer.fontSize)}" text-anchor="${anchor}" ${fontAttrs} letter-spacing="${layer.letterSpacing}" fill="${escapeXml(paint.fill)}"${strokeAttrs} xml:space="preserve">${spans}</text>`;
}

/** shape レイヤーの points をキャンバス座標系の SVG points 属性値へ変換する */
function shapePointsAttr(layer: ShapeLayer): string {
  return shapePoints(layer.shape, layer.width, layer.height, { pointCount: layer.pointCount, innerRatio: layer.innerRatio })
    .map((point) => `${layer.x + point.x},${layer.y + point.y}`)
    .join(' ');
}

function pathDataAttr(path: PathLayer['path']): string {
  return path.map((command) => command.join(' ')).join(' ');
}

/** パス固有座標をレイヤーのx/y/width/heightへ写像する。線幅はstrokeUniformで一定に保つ。 */
function pathElement(layer: PathLayer, mask = false): string {
  const bounds = layer.pathBounds;
  const scaleX = bounds.width > 0 ? layer.width / bounds.width : 1;
  const scaleY = bounds.height > 0 ? layer.height / bounds.height : 1;
  const transform = `translate(${layer.x} ${layer.y}) scale(${scaleX} ${scaleY}) translate(${-bounds.x} ${-bounds.y})`;
  const fill = mask ? (layer.fill ? '#fff' : 'none') : (layer.fill ?? 'none');
  const stroke = mask ? '#fff' : layer.stroke;
  return `<path d="${pathDataAttr(layer.path)}" transform="${transform}" vector-effect="non-scaling-stroke" fill="${escapeXml(fill)}" fill-rule="${layer.fillRule}" stroke="${escapeXml(stroke)}" stroke-width="${layer.strokeWidth}" stroke-linecap="${layer.strokeLineCap}" stroke-linejoin="${layer.strokeLineJoin}"/>`;
}

function renderText(layer: TextLayer): string {
  const defs: string[] = [];
  const bodies: string[] = [];

  let fill = layer.fill;
  if (layer.gradient?.enabled) {
    const gradientId = `ls-grad-${layer.id}`;
    const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
    // stops は offset 昇順を強制しない仕様のため、描画前にソートする
    const stops = [...layer.gradient.stops].sort((a, b) => a.offset - b.offset);
    const stopMarkup = stops
      .map((stop) => {
        const opacityAttr = stop.opacity === undefined ? '' : ` stop-opacity="${stop.opacity}"`;
        return `<stop offset="${stop.offset}" stop-color="${escapeXml(stop.color)}"${opacityAttr}/>`;
      })
      .join('');
    defs.push(`<linearGradient id="${gradientId}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stopMarkup}</linearGradient>`);
    fill = `url(#${gradientId})`;
  }

  // パス構成（順序・シルエット幅・太らせ量）は core の textStylePasses（fabric キャンバスと共有）
  for (const pass of textStylePasses(layer)) {
    if (pass.kind === 'shadow' || pass.kind === 'glow') {
      const filterId = pass.kind === 'shadow' ? `ls-ds-${layer.id}` : `ls-og-${layer.id}`;
      defs.push(`<filter id="${filterId}" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="${pass.blur / 2}"/></filter>`);
      const stroke = pass.silhouetteStrokeWidth > 0 ? { color: pass.color, width: pass.silhouetteStrokeWidth } : undefined;
      const translate = pass.kind === 'shadow' ? ` transform="translate(${pass.offsetX} ${pass.offsetY})"` : '';
      bodies.push(`<g${translate} opacity="${pass.opacity}" filter="url(#${filterId})">${textBody(layer, { fill: pass.color, stroke })}</g>`);
    } else if (pass.kind === 'stroke') {
      bodies.push(textBody(layer, { fill: 'none', stroke: { color: pass.color, width: pass.width } }));
    } else {
      bodies.push(textBody(layer, { fill, useCharFills: true }));
    }
  }

  const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>` : '';
  return `${defsMarkup}<g${rotationTransform(layer)} opacity="${layer.opacity}">${bodies.join('')}</g>`;
}

function croppedImageBody(layer: Extract<Layer, { type: 'image' }>, href: string, asset: AssetRef, filterAttr = ''): string {
  const crop = imageCoverCrop(asset.width, asset.height, layer.width, layer.height, layer.crop!);
  return `<svg x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" viewBox="${crop.x} ${crop.y} ${crop.width} ${crop.height}" preserveAspectRatio="none" overflow="hidden"><image x="0" y="0" width="${asset.width}" height="${asset.height}" href="${escapeXml(href)}" preserveAspectRatio="none"${filterAttr}/></svg>`;
}

function applyImageOutline(layer: Extract<Layer, { type: 'image' }>, markup: string): string {
  const outline = layer.outline;
  if (!outline?.enabled || outline.width <= 0) return markup;
  const filterId = `ls-outline-${layer.id}`;
  const bounds = rotatedLayerBounds(layer);
  const padding = outline.width + 2;
  const definition = `<filter id="${filterId}" filterUnits="userSpaceOnUse" x="${bounds.x - padding}" y="${bounds.y - padding}" width="${bounds.width + padding * 2}" height="${bounds.height + padding * 2}" color-interpolation-filters="sRGB">`
    + `<feMorphology in="SourceAlpha" operator="dilate" radius="${outline.width}" result="ls-outline-expanded"/>`
    + `<feFlood flood-color="${escapeXml(outline.color)}" result="ls-outline-color"/>`
    + '<feComposite in="ls-outline-color" in2="ls-outline-expanded" operator="in" result="ls-outline-painted"/>'
    + '<feComposite in="ls-outline-painted" in2="SourceAlpha" operator="out" result="ls-outline-ring"/>'
    + '<feMerge><feMergeNode in="ls-outline-ring"/><feMergeNode in="SourceGraphic"/></feMerge>'
    + '</filter>';
  return `<defs>${definition}</defs><g filter="url(#${filterId})">${markup}</g>`;
}

async function renderLayer(layer: Layer, resolveAsset?: AssetResolver, asset?: AssetRef): Promise<string> {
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
    case 'path':
      return `<g${rotationTransform(layer)} opacity="${layer.opacity}">${pathElement(layer)}</g>`;
    case 'image': {
      const href = resolveAsset ? await resolveAsset(layer.assetId) : '';
      // レタッチはキャンバス（fabric ColorMatrix）と同一の行列を sRGB 補間で適用し、見た目を一致させる
      const adjusted = hasImageAdjustments(layer.adjustments);
      const filterDef = adjusted
        ? `<defs><filter id="ls-adj-${layer.id}" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${imageAdjustmentsMatrix(layer.adjustments!).map((value) => Math.round(value * 10_000) / 10_000).join(' ')}"/></filter></defs>`
        : '';
      const filterAttr = adjusted ? ` filter="url(#ls-adj-${layer.id})"` : '';
      if (layer.crop && asset) {
        const body = croppedImageBody(layer, href, asset, filterAttr);
        return applyImageOutline(layer, `${filterDef}<g${rotationTransform(layer)} opacity="${layer.opacity}">${body}</g>`);
      }
      return applyImageOutline(layer, `${filterDef}<image x="${layer.x}" y="${layer.y}" width="${layer.width}" height="${layer.height}" href="${escapeXml(href)}" preserveAspectRatio="${layer.preserveAspectRatio ? 'xMidYMid meet' : 'none'}"${filterAttr}${common}/>`);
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
    case 'path':
      return `<g${transform}>${pathElement(layer, true)}</g>`;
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
async function clipDefFor(base: Layer, clipId: string, resolveAsset?: AssetResolver, asset?: AssetRef): Promise<ClipDef> {
  if (base.type === 'path') {
    // 線のみのパスはclipPathではstroke領域が反映されないため、白い線を描くalpha maskにする。
    return {
      def: `<mask id="${clipId}" mask-type="alpha" maskUnits="userSpaceOnUse"><g${rotationTransform(base)}>${pathElement(base, true)}</g></mask>`,
      attribute: 'mask',
    };
  }
  if (base.type === 'image') {
    const href = resolveAsset ? await resolveAsset(base.assetId) : '';
    const image = base.crop && asset
      ? `<g${rotationTransform(base)}>${croppedImageBody(base, href, asset)}</g>`
      : `<image x="${base.x}" y="${base.y}" width="${base.width}" height="${base.height}" href="${escapeXml(href)}" preserveAspectRatio="${base.preserveAspectRatio ? 'xMidYMid meet' : 'none'}"${rotationTransform(base)}/>`;
    return { def: `<mask id="${clipId}" mask-type="alpha" maskUnits="userSpaceOnUse">${image}</mask>`, attribute: 'mask' };
  }
  return { def: `<clipPath id="${clipId}">${clipShape(base)}</clipPath>`, attribute: 'clip-path' };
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
  await Promise.all([...usedBases.values()].map(async (base) => {
    const asset = base.type === 'image' ? document.assets[base.assetId] : undefined;
    clipDefs.set(base.id, await clipDefFor(base, `ls-clip-${base.id}`, resolveAsset, asset));
  }));

  const layers = await Promise.all(page.layerOrder.map(async (id) => {
    const layer = page.layers[id];
    if (!layer) return '';
    const asset = layer.type === 'image' ? document.assets[layer.assetId] : undefined;
    const markup = applyLayerEffects(layer, await renderLayer(layer, resolveAsset, asset));
    if (!markup || !layer.clipToBelow) return markup;
    const base = clipBaseFor(page, id);
    const clip = base ? clipDefs.get(base.id) : undefined;
    if (!base || !clip) return markup;
    return `<g ${clip.attribute}="url(#ls-clip-${base.id})">${markup}</g>`;
  }));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${page.canvas.width}" height="${page.canvas.height}" viewBox="0 0 ${page.canvas.width} ${page.canvas.height}" role="img" aria-label="${escapeXml(`${document.name} ${page.name}`)}" style="isolation:isolate">`,
    '<style>text{font-kerning:normal;text-rendering:geometricPrecision}</style>',
    clipDefs.size ? `<defs>${[...clipDefs.values()].map((clip) => clip.def).join('')}</defs>` : '',
    `<rect width="100%" height="100%" fill="${escapeXml(page.canvas.background)}"/>`,
    ...layers,
    '</svg>',
  ].join('');
}
