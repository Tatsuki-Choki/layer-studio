import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  ActiveSelection,
  Canvas,
  Color,
  Ellipse,
  FabricImage,
  FabricObject,
  filters,
  Gradient,
  Group,
  Line,
  Path as FabricPath,
  PencilBrush,
  Polygon,
  Rect,
  Shadow,
  Textbox,
} from 'fabric';
import {
  clipBaseFor,
  gradientCoords,
  hasImageAdjustments,
  hasLockedGroupMember,
  imageCoverCrop,
  imageAdjustmentsMatrix,
  remapTextMetadataForEdit,
  shapePoints,
  splitGraphemes,
  TEXT_LIMITS,
  textStylePasses,
  verticalTextLayout,
  type DesignPage,
  type Layer,
  type ImageOutline,
  type PathLayer,
  type ShapeKind,
  type ShapeLayer,
  type TextLayer,
} from '@layer-studio/core';
import { studioApi } from '../lib/api';
import { canvasFontFamily, clamp, defaultLayerSize } from '../lib/model';
import { useEditorStore, type EditorTool } from '../store/editor-store';

/** バウンディングボックスをドラッグして作るツール。自由パスはPencilBrushの別経路。 */
type DraftTool = 'text' | 'rectangle' | 'ellipse' | 'line' | 'shape';
function isDraftTool(tool: EditorTool): tool is DraftTool {
  return tool === 'text' || tool === 'rectangle' || tool === 'ellipse' || tool === 'line' || tool === 'shape';
}
const ACCENT = '#007aff';

type DraftGeometry = { x: number; y: number; width: number; height: number; flipY?: boolean };

function draftGeometry(tool: DraftTool, startX: number, startY: number, curX: number, curY: number, shiftKey: boolean): DraftGeometry {
  let dx = curX - startX;
  let dy = curY - startY;
  if (tool === 'line') {
    if (shiftKey) {
      const angle = Math.atan2(dy, dx);
      const step = Math.PI / 4;
      const snapped = Math.round(angle / step) * step;
      const length = Math.hypot(dx, dy);
      dx = Math.cos(snapped) * length;
      dy = Math.sin(snapped) * length;
    }
    const flipY = Math.sign(dx) * Math.sign(dy) < 0;
    return { x: Math.min(startX, startX + dx), y: Math.min(startY, startY + dy), width: Math.abs(dx), height: Math.abs(dy), flipY };
  }
  if (shiftKey && (tool === 'rectangle' || tool === 'ellipse' || tool === 'shape')) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * side;
    dy = (dy < 0 ? -1 : 1) * side;
  }
  return { x: Math.min(startX, startX + dx), y: Math.min(startY, startY + dy), width: Math.abs(dx), height: Math.abs(dy) };
}

/** ドラッグ中のゴースト表示用スタイル。選択・書き出し対象から除外する。 */
function ghostStyle() {
  return {
    fill: 'rgba(0,122,255,.12)',
    stroke: ACCENT,
    strokeWidth: 1.5,
    strokeDashArray: [6, 4],
    strokeUniform: true,
    selectable: false,
    evented: false,
    excludeFromExport: true,
  };
}

/** ツールに応じたドラッグ中プレビュー図形。line/shape は点列ベースのため毎回作り直す。 */
function buildGhost(tool: DraftTool, shapeKind: ShapeKind, geometry: DraftGeometry): FabricObject {
  const style = ghostStyle();
  if (tool === 'line') {
    const y1 = geometry.flipY ? geometry.height : 0;
    const y2 = geometry.flipY ? 0 : geometry.height;
    return new Line([0, y1, geometry.width, y2], { ...style, left: geometry.x, top: geometry.y });
  }
  if (tool === 'shape') {
    return new Polygon(shapePoints(shapeKind, Math.max(geometry.width, 1), Math.max(geometry.height, 1)), { ...style, left: geometry.x, top: geometry.y });
  }
  if (tool === 'ellipse') {
    return new Ellipse({ ...style, left: geometry.x, top: geometry.y, rx: geometry.width / 2, ry: geometry.height / 2 });
  }
  return new Rect({
    ...style, left: geometry.x, top: geometry.y, width: geometry.width, height: geometry.height,
    rx: tool === 'rectangle' ? Math.min(16, geometry.width / 4, geometry.height / 4) : 0,
  });
}

/** shape レイヤーの points を fabric.Polygon 用のローカル座標(0,0起点)へ変換する */
function fabricShapePoints(layer: Pick<ShapeLayer, 'shape' | 'width' | 'height' | 'pointCount' | 'innerRatio'>) {
  return shapePoints(layer.shape, layer.width, layer.height, { pointCount: layer.pointCount, innerRatio: layer.innerRatio });
}

type StudioObject = FabricObject & {
  layerId?: string;
  /** エフェクト分離グループでも保存上のレイヤー寸法を維持する。 */
  studioGeometryWidth?: number;
  studioGeometryHeight?: number;
  /** Pathのleft/topは線幅を含むため、保存上の幾何左上へ戻す補正。 */
  studioPositionOffsetX?: number;
  studioPositionOffsetY?: number;
};

/**
 * 画像要素は assetId 単位でキャッシュし、ドキュメント更新のたびの再フェッチ・再デコードを避ける。
 * 複数の FabricImage が同じ HTMLImageElement を共有しても描画には問題ない。
 */
const imageElementCache = new Map<string, Promise<HTMLImageElement>>();
function loadAssetImage(assetId: string): Promise<HTMLImageElement> {
  let cached = imageElementCache.get(assetId);
  if (!cached) {
    cached = new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.crossOrigin = 'anonymous';
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`画像を読み込めません: ${assetId}`));
      element.src = studioApi.assetUrl(assetId);
    });
    cached.catch(() => imageElementCache.delete(assetId));
    imageElementCache.set(assetId, cached);
  }
  return cached;
}

/**
 * レタッチ適用済み画像のキャッシュ（アセットごとに直近1件）。
 * ドキュメントは編集のたびに再構築されるため、行列が変わらない限り
 * フル解像度へのフィルタ再適用（数十ms/枚）を繰り返さないようにする。
 * 同一アセットを異なるレタッチ値で複数配置した場合のみ再計算が起きる。
 */
const filteredImageCache = new Map<string, { key: string; element: HTMLCanvasElement }>();
async function adjustedImageSource(layer: Extract<Layer, { type: 'image' }>): Promise<HTMLImageElement | HTMLCanvasElement> {
  const element = await loadAssetImage(layer.assetId);
  if (!hasImageAdjustments(layer.adjustments)) return element;
  // 書き出し（SVG feColorMatrix）と同じ行列を適用して WYSIWYG を保つ
  const matrix = imageAdjustmentsMatrix(layer.adjustments!);
  const key = matrix.join(',');
  const cached = filteredImageCache.get(layer.assetId);
  if (cached?.key === key) return cached.element;
  const staging = new FabricImage(element);
  staging.filters = [new filters.ColorMatrix({ matrix })];
  staging.applyFilters();
  const filtered = staging.getElement() as HTMLCanvasElement;
  filteredImageCache.set(layer.assetId, { key, element: filtered });
  return filtered;
}

type FabricImageSource = HTMLImageElement | HTMLCanvasElement;

const OUTLINE_MASK_MAX_SIDE = 2_048;

/** SVG feMorphology と同じ矩形カーネルのalpha膨張を、行・列のsliding maximumでO(px)生成する。 */
function dilateAlpha(source: Uint8ClampedArray, width: number, height: number, radiusX: number, radiusY: number) {
  const horizontal = new Uint8ClampedArray(source.length);
  const output = new Uint8ClampedArray(source.length);
  const rowQueue = new Int32Array(width);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let head = 0;
    let tail = 0;
    for (let cursor = 0; cursor < width + radiusX; cursor += 1) {
      if (cursor < width) {
        const value = source[row + cursor]!;
        while (tail > head && source[row + rowQueue[tail - 1]!]! <= value) tail -= 1;
        rowQueue[tail++] = cursor;
      }
      const minimum = cursor - radiusX * 2;
      while (tail > head && rowQueue[head]! < minimum) head += 1;
      const outputX = cursor - radiusX;
      if (outputX >= 0 && outputX < width && tail > head) horizontal[row + outputX] = source[row + rowQueue[head]!]!;
    }
  }

  const columnQueue = new Int32Array(height);
  for (let x = 0; x < width; x += 1) {
    let head = 0;
    let tail = 0;
    for (let cursor = 0; cursor < height + radiusY; cursor += 1) {
      if (cursor < height) {
        const value = horizontal[cursor * width + x]!;
        while (tail > head && horizontal[columnQueue[tail - 1]! * width + x]! <= value) tail -= 1;
        columnQueue[tail++] = cursor;
      }
      const minimum = cursor - radiusY * 2;
      while (tail > head && columnQueue[head]! < minimum) head += 1;
      const outputY = cursor - radiusY;
      if (outputY >= 0 && outputY < height && tail > head) output[outputY * width + x] = horizontal[columnQueue[head]! * width + x]!;
    }
  }
  return output;
}

/** 表示解像度へ縮小したalphaから縁取りリングを一度だけ生成し、以後の描画で再利用する。 */
class OutlinedFabricImage extends FabricImage {
  studioOutline: ImageOutline | undefined = undefined;
  private studioOutlineMask?: { key: string; canvas: HTMLCanvasElement };

  private outlineMask(outline: ImageOutline): HTMLCanvasElement | undefined {
    const element = this.getElement() as HTMLImageElement | HTMLCanvasElement;
    if (!element || this.width <= 0 || this.height <= 0) return undefined;
    const objectScaleX = Math.max(0.0001, Math.abs(this.scaleX || 1));
    const objectScaleY = Math.max(0.0001, Math.abs(this.scaleY || 1));
    const renderedWidth = Math.max(1, this.width * objectScaleX);
    const renderedHeight = Math.max(1, this.height * objectScaleY);
    const resolutionScale = Math.min(1, OUTLINE_MASK_MAX_SIDE / renderedWidth, OUTLINE_MASK_MAX_SIDE / renderedHeight);
    const width = Math.max(1, Math.ceil(renderedWidth * resolutionScale));
    const height = Math.max(1, Math.ceil(renderedHeight * resolutionScale));
    const radiusX = Math.max(1, Math.ceil(outline.width * width / renderedWidth));
    const radiusY = Math.max(1, Math.ceil(outline.width * height / renderedHeight));
    const key = `${outline.color}:${outline.width}:${this.cropX}:${this.cropY}:${this.width}:${this.height}:${width}:${height}`;
    if (this.studioOutlineMask?.key === key) return this.studioOutlineMask.canvas;

    const sourceMask = window.document.createElement('canvas');
    sourceMask.width = width;
    sourceMask.height = height;
    const sourceContext = sourceMask.getContext('2d', { willReadFrequently: true });
    if (!sourceContext) return undefined;
    const sourceWidth = element instanceof HTMLImageElement ? element.naturalWidth : element.width;
    const sourceHeight = element instanceof HTMLImageElement ? element.naturalHeight : element.height;
    const cropX = Math.max(0, this.cropX);
    const cropY = Math.max(0, this.cropY);
    const drawWidth = Math.min(this.width, sourceWidth - cropX);
    const drawHeight = Math.min(this.height, sourceHeight - cropY);
    sourceContext.drawImage(element, cropX, cropY, drawWidth, drawHeight, 0, 0, width, height);
    const sourcePixels = sourceContext.getImageData(0, 0, width, height).data;
    const paddedWidth = width + radiusX * 2;
    const paddedHeight = height + radiusY * 2;
    const alpha = new Uint8ClampedArray(paddedWidth * paddedHeight);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        alpha[(y + radiusY) * paddedWidth + x + radiusX] = sourcePixels[(y * width + x) * 4 + 3]!;
      }
    }
    const expanded = dilateAlpha(alpha, paddedWidth, paddedHeight, radiusX, radiusY);
    const ring = window.document.createElement('canvas');
    ring.width = paddedWidth;
    ring.height = paddedHeight;
    const ringContext = ring.getContext('2d');
    if (!ringContext) return undefined;
    const ringPixels = ringContext.createImageData(paddedWidth, paddedHeight);
    for (let index = 0; index < alpha.length; index += 1) {
      ringPixels.data[index * 4] = 255;
      ringPixels.data[index * 4 + 1] = 255;
      ringPixels.data[index * 4 + 2] = 255;
      ringPixels.data[index * 4 + 3] = Math.max(0, expanded[index]! - alpha[index]!);
    }
    ringContext.putImageData(ringPixels, 0, 0);
    ringContext.globalCompositeOperation = 'source-in';
    ringContext.fillStyle = outline.color;
    ringContext.fillRect(0, 0, paddedWidth, paddedHeight);
    this.studioOutlineMask = { key, canvas: ring };
    return ring;
  }

  shouldCache() {
    return Boolean(this.studioOutline?.enabled) || super.shouldCache();
  }

  _getCacheCanvasDimensions() {
    const dimensions = super._getCacheCanvasDimensions();
    const width = this.studioOutline?.enabled ? this.studioOutline.width : 0;
    const ownScaleX = Math.max(0.0001, Math.abs(this.scaleX || 1));
    const ownScaleY = Math.max(0.0001, Math.abs(this.scaleY || 1));
    return {
      ...dimensions,
      width: dimensions.width + Math.ceil(width * dimensions.zoomX / ownScaleX * 2),
      height: dimensions.height + Math.ceil(width * dimensions.zoomY / ownScaleY * 2),
    };
  }

  _render(ctx: CanvasRenderingContext2D) {
    const outline = this.studioOutline;
    if (outline?.enabled && outline.width > 0) {
      const mask = this.outlineMask(outline);
      if (mask) {
        const scaleX = Math.max(0.0001, Math.abs(this.scaleX || 1));
        const scaleY = Math.max(0.0001, Math.abs(this.scaleY || 1));
        const paddingX = outline.width / scaleX;
        const paddingY = outline.width / scaleY;
        ctx.drawImage(
          mask,
          -this.width / 2 - paddingX,
          -this.height / 2 - paddingY,
          this.width + paddingX * 2,
          this.height + paddingY * 2,
        );
      }
    }
    super._render(ctx);
  }
}

/** 画像フレームの表示計算。crop がある場合は元画像の一部を cover で切り抜く。 */
function fabricImageForLayer(
  layer: Extract<Layer, { type: 'image' }>,
  source: FabricImageSource,
  options: ConstructorParameters<typeof FabricImage>[1],
): OutlinedFabricImage {
  const sourceWidth = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const sourceHeight = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (layer.crop) {
    const crop = imageCoverCrop(sourceWidth, sourceHeight, layer.width, layer.height, layer.crop);
    const image = new OutlinedFabricImage(source, {
      ...options,
      cropX: crop.x,
      cropY: crop.y,
      width: crop.width,
      height: crop.height,
      scaleX: layer.width / crop.width,
      scaleY: layer.height / crop.height,
    });
    image.studioOutline = layer.outline;
    return image;
  }
  if (layer.preserveAspectRatio) {
    const scale = Math.min(layer.width / Math.max(1, sourceWidth), layer.height / Math.max(1, sourceHeight));
    const renderedWidth = sourceWidth * scale;
    const renderedHeight = sourceHeight * scale;
    const image = new OutlinedFabricImage(source, {
      ...options,
      left: (options?.left ?? layer.x) + (layer.width - renderedWidth) / 2,
      top: (options?.top ?? layer.y) + (layer.height - renderedHeight) / 2,
      scaleX: scale,
      scaleY: scale,
    });
    image.studioOutline = layer.outline;
    return image;
  }
  const image = new OutlinedFabricImage(source, {
    ...options,
    scaleX: layer.width / Math.max(1, sourceWidth),
    scaleY: layer.height / Math.max(1, sourceHeight),
  });
  image.studioOutline = layer.outline;
  return image;
}

/**
 * fabric は charSpacing が 0 だと行をまとめて 1 回で描くため、
 * ペアカーニングがあるときは極小値を入れて 1 文字ずつの描画パスを強制する。
 */
function studioCharSpacing(layer: TextLayer): number {
  const tracking = layer.fontSize ? (layer.letterSpacing / layer.fontSize) * 1000 : 0;
  if (tracking !== 0) return tracking;
  return layer.kerning && Object.keys(layer.kerning).length ? 0.0001 : 0;
}

type StudioFabricCharStyle = { fontSize?: number; fill?: string; fontWeight?: number };

/** 通しindexの文字書式を fabric の per-char styles 形式（元の行/桁）へ変換する。 */
function fabricStylesFromTextLayer(layer: TextLayer): Record<number, Record<number, StudioFabricCharStyle>> | undefined {
  if (!Object.keys(layer.charSizes ?? {}).length && !Object.keys(layer.charStyles ?? {}).length) return undefined;
  const styles: Record<number, Record<number, StudioFabricCharStyle>> = {};
  const lines = layer.text.split('\n');
  let base = 0;
  lines.forEach((line, lineIndex) => {
    const count = splitGraphemes(line).length;
    for (let charIndex = 0; charIndex < count; charIndex += 1) {
      const key = String(base + charIndex);
      const size = layer.charSizes?.[key];
      const charStyle = layer.charStyles?.[key];
      const style: StudioFabricCharStyle = {};
      if (size !== undefined) style.fontSize = size;
      if (charStyle?.fill !== undefined) style.fill = charStyle.fill;
      if (charStyle?.fontWeight !== undefined) style.fontWeight = charStyle.fontWeight;
      if (Object.keys(style).length) (styles[lineIndex] ??= {})[charIndex] = style;
    }
    base += count + 1;
  });
  return styles;
}

function deviceScale(object: FabricObject): number {
  const canvas = object.canvas;
  if (!canvas) return 1;
  return canvas.getZoom() * (canvas.getRetinaScaling?.() ?? 1);
}

type TextPaintHooks = {
  /** overrideColor があるときはその平色で塗る（光彩・シャドウのシルエット用） */
  renderFill: (ctx: CanvasRenderingContext2D, overrideColor?: string) => void;
  renderStroke: (ctx: CanvasRenderingContext2D, color: string, width: number) => void;
};

/**
 * Photoshop 風レイヤースタイル（光彩・シャドウ・多重境界線）を適用する。
 * パス構成（順序・シルエット幅・太らせ量）は core の textStylePasses（SVG レンダラーと共有）。
 */
function paintTextPasses(object: FabricObject, layer: TextLayer, ctx: CanvasRenderingContext2D, hooks: TextPaintHooks) {
  const scale = deviceScale(object);
  for (const pass of textStylePasses(layer)) {
    if (pass.kind === 'shadow' || pass.kind === 'glow') {
      ctx.save();
      ctx.globalAlpha *= pass.opacity;
      ctx.shadowColor = pass.color;
      ctx.shadowBlur = pass.blur * scale;
      ctx.shadowOffsetX = pass.kind === 'shadow' ? pass.offsetX * scale : 0;
      ctx.shadowOffsetY = pass.kind === 'shadow' ? pass.offsetY * scale : 0;
      if (pass.silhouetteStrokeWidth > 0) hooks.renderStroke(ctx, pass.color, pass.silhouetteStrokeWidth);
      hooks.renderFill(ctx, pass.color);
      ctx.restore();
    } else if (pass.kind === 'stroke') {
      hooks.renderStroke(ctx, pass.color, pass.width);
    } else {
      hooks.renderFill(ctx);
    }
  }
}

/** 横書きテキスト。Fabric の Textbox にレイヤースタイルの描画パスを重ね、ペアカーニングを送り幅に反映する。 */
class StyledTextbox extends Textbox {
  studioLayer?: TextLayer;
  studioKernDirty = false;
  studioSizesDirty = false;

  /** 影・光彩では文字ごとの色を一時的に単色へ置換し、正しいシルエットを描く。 */
  private studioRenderWithUniformFill(color: string, render: () => void) {
    const previousFill = this.fill;
    const previousStyles = this.styles;
    const styles = previousStyles as Record<number, Record<number, StudioFabricCharStyle>>;
    this.fill = color;
    this.styles = Object.fromEntries(Object.entries(styles ?? {}).map(([line, chars]) => [
      line,
      Object.fromEntries(Object.entries(chars).map(([index, style]) => [index, { ...style, fill: color }])),
    ]));
    render();
    this.fill = previousFill;
    this.styles = previousStyles;
  }

  /**
   * lineIndex/charIndex を「改行込みの通し grapheme index」へ変換する。
   * skipLeft=true は _wrapLine からの計測で、lineIndex が折返し前の行を指す。
   */
  private studioGlobalIndex(lineIndex: number, charIndex: number, skipLeft?: boolean): number {
    const internals = this as unknown as {
      _styleMap?: Record<number, { line: number; offset: number }>;
      _unwrappedTextLines?: string[][];
    };
    const unwrapped = internals._unwrappedTextLines ?? [];
    let originalLine = lineIndex;
    let base = 0;
    if (!skipLeft) {
      const map = internals._styleMap?.[lineIndex];
      originalLine = map?.line ?? lineIndex;
      base = map?.offset ?? 0;
    }
    for (let cursor = 0; cursor < originalLine; cursor += 1) base += (unwrapped[cursor]?.length ?? 0) + 1;
    return base + charIndex;
  }

  /** ギャップ（前の文字との間）のカーニングを kernedWidth と left に注入する */
  _getGraphemeBox(grapheme: string, lineIndex: number, charIndex: number, prevGrapheme?: string, skipLeft?: boolean) {
    const box = super._getGraphemeBox(grapheme, lineIndex, charIndex, prevGrapheme, skipLeft);
    const kerning = this.studioLayer?.kerning;
    if (!kerning || charIndex === 0) return box;
    const globalIndex = this.studioGlobalIndex(lineIndex, charIndex, skipLeft);
    const kern = kerning[String(globalIndex - 1)];
    if (kern) {
      box.kernedWidth += kern;
      if (!skipLeft) box.left += kern; // 後続文字の left は previousBox.left から連鎖して伝播する
    }
    return box;
  }

  _renderText(ctx: CanvasRenderingContext2D) {
    const layer = this.studioLayer;
    const painter = this as unknown as {
      _renderTextFill: (context: CanvasRenderingContext2D) => void;
      _renderTextStroke: (context: CanvasRenderingContext2D) => void;
    };
    if (!layer || (!layer.strokes?.length && !layer.outerGlow?.enabled && !layer.dropShadow?.enabled)) {
      super._renderText(ctx);
      return;
    }
    paintTextPasses(this, layer, ctx, {
      renderFill: (context, overrideColor) => {
        if (!overrideColor) { painter._renderTextFill(context); return; }
        this.studioRenderWithUniformFill(overrideColor, () => painter._renderTextFill(context));
      },
      renderStroke: (context, color, width) => {
        const previous = { stroke: this.stroke, strokeWidth: this.strokeWidth, strokeLineJoin: this.strokeLineJoin };
        this.stroke = color;
        this.strokeWidth = width;
        this.strokeLineJoin = 'round';
        painter._renderTextStroke(context);
        Object.assign(this, previous);
      },
    });
  }
}

/** 縦書きテキスト。グリフ配置は core の verticalTextLayout（SVG レンダラーと共有）。 */
class VerticalText extends FabricObject {
  studioLayer!: TextLayer;
  text = '';

  _render(ctx: CanvasRenderingContext2D) {
    const layer = this.studioLayer;
    const chars = verticalTextLayout(layer, this.width, this.height);
    ctx.save();
    ctx.translate(-this.width / 2, -this.height / 2);
    ctx.font = `${layer.fontWeight} ${layer.fontSize}px ${canvasFontFamily(layer.fontFamily)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let mainFill: string | CanvasGradient = layer.fill;
    if (layer.gradient?.enabled) {
      const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
      const gradient = ctx.createLinearGradient(x1 * this.width, y1 * this.height, x2 * this.width, y2 * this.height);
      // stops は offset 昇順を強制しない仕様のため、描画前にソートする
      const stops = [...layer.gradient.stops].sort((a, b) => a.offset - b.offset);
      for (const stop of stops) {
        gradient.addColorStop(stop.offset, colorWithOpacity(stop.color, stop.opacity));
      }
      mainFill = gradient;
    }

    const setFont = (size: number, globalIndex: number) => {
      const weight = layer.charStyles?.[String(globalIndex)]?.fontWeight ?? layer.fontWeight;
      ctx.font = `${weight} ${size}px ${canvasFontFamily(layer.fontFamily)}`;
    };
    const fillAll = (style: string | CanvasGradient, useCharFills: boolean) => {
      chars.forEach(({ char, x, y, size, globalIndex }) => {
        const charFill = useCharFills ? layer.charStyles?.[String(globalIndex)]?.fill : undefined;
        ctx.fillStyle = charFill ?? style;
        setFont(size, globalIndex);
        ctx.fillText(char, x, y);
      });
    };
    const strokeAll = (color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      chars.forEach(({ char, x, y, size, globalIndex }) => { setFont(size, globalIndex); ctx.strokeText(char, x, y); });
    };

    paintTextPasses(this, layer, ctx, {
      renderFill: (_context, overrideColor) => fillAll(overrideColor ?? mainFill, !overrideColor),
      renderStroke: (_context, color, width) => strokeAll(color, width),
    });

    ctx.restore();
  }
}

/** 自由形式のCSS色文字列に opacity（未指定は1）を合成してrgba()にする。グラデーションストップ用。 */
function colorWithOpacity(color: string, opacity: number | undefined): string {
  if (opacity === undefined) return color;
  const parsed = new Color(color);
  parsed.setAlpha(parsed.getAlpha() * opacity);
  return parsed.toRgba();
}

/** Fabric の共通合成設定。テキスト影は多重境界線も含める既存の専用描画を使う。 */
function fabricLayerEffects(layer: Layer): { globalCompositeOperation: GlobalCompositeOperation; shadow?: Shadow } {
  const globalCompositeOperation: GlobalCompositeOperation = layer.blendMode && layer.blendMode !== 'normal'
    ? layer.blendMode
    : 'source-over';
  const shadow = layer.type === 'text' ? undefined : layer.dropShadow;
  if (!shadow?.enabled) return { globalCompositeOperation };

  const color = new Color(shadow.color);
  color.setAlpha(color.getAlpha() * shadow.opacity);
  return {
    globalCompositeOperation,
    shadow: new Shadow({
      color: color.toRgba(),
      blur: shadow.blur,
      offsetX: shadow.offsetX,
      offsetY: shadow.offsetY,
      // シャドウ対象は分離キャッシュ後の最終アルファ。塗り・線へ個別適用しない。
      affectStroke: false,
      nonScaling: true,
    }),
  };
}

/**
 * シャドウと描画モードを一度の合成として扱うためのキャッシュグループ。
 * Fabric は影付きの子を持つ Group のキャッシュを通常は無効化するため、ここだけ明示的に有効化する。
 */
class IsolatedLayerEffectsGroup extends Group {
  studioEffectPadding = 0;

  shouldCache() {
    this.ownCaching = true;
    return true;
  }

  _getCacheCanvasDimensions() {
    const dimensions = super._getCacheCanvasDimensions();
    const horizontalPadding = Math.ceil(this.studioEffectPadding * dimensions.zoomX * 2);
    const verticalPadding = Math.ceil(this.studioEffectPadding * dimensions.zoomY * 2);
    return {
      ...dimensions,
      width: dimensions.width + horizontalPadding,
      height: dimensions.height + verticalPadding,
    };
  }
}

function baseOptions(layer: Layer) {
  return {
    left: layer.x,
    top: layer.y,
    angle: layer.rotation,
    opacity: layer.opacity,
    ...fabricLayerEffects(layer),
    visible: layer.visible,
    selectable: !layer.locked,
    evented: !layer.locked,
    lockMovementX: layer.locked,
    lockMovementY: layer.locked,
    lockRotation: layer.locked,
    lockScalingX: layer.locked,
    lockScalingY: layer.locked,
    transparentCorners: false,
    cornerStyle: 'circle' as const,
    cornerColor: '#ffffff',
    cornerStrokeColor: '#007aff',
    borderColor: '#007aff',
    cornerSize: 12,
    borderScaleFactor: 1.5,
    padding: 1,
  };
}

async function objectFromLayer(layer: Layer): Promise<StudioObject> {
  let object: StudioObject;
  if (layer.type === 'text') {
    if (layer.writingMode === 'vertical') {
      const vertical = new VerticalText({
        ...baseOptions(layer),
        width: layer.width,
        height: layer.height,
        objectCaching: false,
      }) as VerticalText & StudioObject;
      vertical.studioLayer = layer;
      vertical.text = layer.text;
      object = vertical;
    } else {
      // 光彩・シャドウはオブジェクト境界の外に描くためキャッシュ不可。無装飾テキストは
      // fabric 既定のビットマップキャッシュを活かしてドラッグ中の再描画を軽くする。
      const paintsOutsideBounds = Boolean(layer.strokes?.length || layer.outerGlow?.enabled || layer.dropShadow?.enabled);
      const textbox = new StyledTextbox(layer.text, {
        ...baseOptions(layer),
        width: layer.width,
        fontFamily: canvasFontFamily(layer.fontFamily),
        fontSize: layer.fontSize,
        fontWeight: layer.fontWeight,
        lineHeight: layer.lineHeight,
        charSpacing: studioCharSpacing(layer),
        textAlign: layer.textAlign,
        fill: layer.fill,
        splitByGrapheme: true,
        objectCaching: !paintsOutsideBounds,
      }) as StyledTextbox & StudioObject;
      textbox.editable = !layer.locked;
      textbox.studioLayer = layer;
      const charStyles = fabricStylesFromTextLayer(layer);
      if (charStyles) {
        (textbox as unknown as { styles: unknown }).styles = charStyles;
        textbox.initDimensions();
      }
      if (layer.gradient?.enabled) {
        const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
        // stops は offset 昇順を強制しない仕様のため、描画前にソートする
        const stops = [...layer.gradient.stops].sort((a, b) => a.offset - b.offset);
        textbox.set('fill', new Gradient({
          type: 'linear',
          gradientUnits: 'percentage',
          coords: { x1, y1, x2, y2 },
          colorStops: stops.map((stop) => ({
            offset: stop.offset,
            color: colorWithOpacity(stop.color, stop.opacity),
          })),
        }));
      }
      object = textbox;
    }
  } else if (layer.type === 'rectangle') {
    object = new Rect({
      ...baseOptions(layer),
      left: layer.x - layer.strokeWidth / 2,
      top: layer.y - layer.strokeWidth / 2,
      width: layer.width, height: layer.height,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      rx: layer.cornerRadius, ry: layer.cornerRadius,
    }) as StudioObject;
    object.studioPositionOffsetX = layer.strokeWidth / 2;
    object.studioPositionOffsetY = layer.strokeWidth / 2;
  } else if (layer.type === 'ellipse') {
    object = new Ellipse({
      ...baseOptions(layer),
      left: layer.x - layer.strokeWidth / 2,
      top: layer.y - layer.strokeWidth / 2,
      rx: layer.width / 2, ry: layer.height / 2,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
    }) as StudioObject;
    object.studioPositionOffsetX = layer.strokeWidth / 2;
    object.studioPositionOffsetY = layer.strokeWidth / 2;
  } else if (layer.type === 'line') {
    const y1 = layer.flipY ? layer.height : 0;
    const y2 = layer.flipY ? 0 : layer.height;
    object = new Line([0, y1, layer.width, y2], {
      ...baseOptions(layer),
      left: layer.x - layer.strokeWidth / 2,
      top: layer.y - layer.strokeWidth / 2,
      stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      strokeLineCap: 'round',
    }) as StudioObject;
    object.studioPositionOffsetX = layer.strokeWidth / 2;
    object.studioPositionOffsetY = layer.strokeWidth / 2;
  } else if (layer.type === 'path') {
    const scaleX = layer.pathBounds.width > 0 ? layer.width / layer.pathBounds.width : 1;
    const scaleY = layer.pathBounds.height > 0 ? layer.height / layer.pathBounds.height : 1;
    object = new FabricPath(layer.path, {
      ...baseOptions(layer),
      lockScalingX: layer.locked || layer.pathBounds.width === 0,
      lockScalingY: layer.locked || layer.pathBounds.height === 0,
      left: layer.x - layer.strokeWidth / 2,
      top: layer.y - layer.strokeWidth / 2,
      scaleX,
      scaleY,
      fill: layer.fill,
      fillRule: layer.fillRule,
      stroke: layer.stroke,
      strokeWidth: layer.strokeWidth,
      strokeLineCap: layer.strokeLineCap,
      strokeLineJoin: layer.strokeLineJoin,
      strokeUniform: true,
    }) as StudioObject;
    object.studioPositionOffsetX = layer.strokeWidth / 2;
    object.studioPositionOffsetY = layer.strokeWidth / 2;
  } else if (layer.type === 'shape') {
    object = new Polygon(fabricShapePoints(layer), {
      ...baseOptions(layer),
      left: layer.x - layer.strokeWidth / 2,
      top: layer.y - layer.strokeWidth / 2,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      strokeLineJoin: 'round',
    }) as StudioObject;
    object.studioPositionOffsetX = layer.strokeWidth / 2;
    object.studioPositionOffsetY = layer.strokeWidth / 2;
  } else {
    const source = await adjustedImageSource(layer);
    if (!layer.crop && layer.preserveAspectRatio) {
      const image = fabricImageForLayer(layer, source, { left: layer.x, top: layer.y });
      image.set({ selectable: false, evented: false });
      // 透明フレームで保存上のW/Hを選択境界として維持し、画像本体はmeetで中央配置する。
      const frame = new Rect({
        left: layer.x,
        top: layer.y,
        width: layer.width,
        height: layer.height,
        fill: 'rgba(0,0,0,0)',
        strokeWidth: 0,
        selectable: false,
        evented: false,
      });
      object = new Group([frame, image], {
        ...baseOptions(layer),
        left: layer.x,
        top: layer.y,
        subTargetCheck: false,
        interactive: false,
      }) as StudioObject;
      object.studioGeometryWidth = layer.width;
      object.studioGeometryHeight = layer.height;
    } else {
      object = fabricImageForLayer(layer, source, baseOptions(layer)) as StudioObject;
    }
  }
  // 影は塗り・線をまとめた最終アルファへ一度だけ適用する。テキストの複数描画パスも、
  // 非通常モード時はキャッシュへ先に合成してから背景と一度だけブレンドする。
  const isolateCommonShadow = layer.type !== 'text' && Boolean(layer.dropShadow?.enabled);
  const isolateTextPasses = layer.type === 'text'
    && Boolean(layer.blendMode && layer.blendMode !== 'normal')
    && Boolean(layer.strokes?.length || layer.outerGlow?.enabled || layer.dropShadow?.enabled);
  if (isolateCommonShadow || isolateTextPasses) {
    const shadow = layer.dropShadow;
    const positionOffsetX = object.studioPositionOffsetX ?? 0;
    const positionOffsetY = object.studioPositionOffsetY ?? 0;
    object.set({
      left: 0,
      top: 0,
      angle: 0,
      opacity: 1,
      visible: true,
      selectable: false,
      evented: false,
      globalCompositeOperation: 'source-over',
      shadow: null,
    });
    const isolated = new IsolatedLayerEffectsGroup([object], {
      ...baseOptions(layer),
      left: layer.x - positionOffsetX,
      top: layer.y - positionOffsetY,
      objectCaching: true,
      subTargetCheck: false,
      interactive: false,
    }) as IsolatedLayerEffectsGroup & StudioObject;
    const textPadding = layer.type === 'text'
      ? Math.max(
        ...(layer.strokes ?? []).map((stroke) => stroke.width * 2),
        layer.outerGlow?.enabled ? layer.outerGlow.blur * 3 : 0,
        layer.dropShadow?.enabled
          ? layer.dropShadow.blur * 3 + Math.abs(layer.dropShadow.offsetX) + Math.abs(layer.dropShadow.offsetY)
          : 0,
      )
      : 0;
    isolated.studioEffectPadding = Math.max(
      textPadding,
      shadow?.enabled ? shadow.blur * 3 + Math.abs(shadow.offsetX) + Math.abs(shadow.offsetY) : 0,
    ) + 2;
    isolated.studioGeometryWidth = layer.width;
    isolated.studioGeometryHeight = layer.height;
    isolated.studioPositionOffsetX = positionOffsetX;
    isolated.studioPositionOffsetY = positionOffsetY;
    const needsBlendIsolation = isolateCommonShadow
      && Boolean(layer.blendMode && layer.blendMode !== 'normal');
    if (needsBlendIsolation) {
      // inner: 影＋本体をsource-overで完成させる。outer: 完成キャッシュを背景へ一度だけブレンドする。
      // SVGではfeOffsetが回転後の座標系なので、outer回転で相殺されるよう影ベクトルを逆回転する。
      if (isolated.shadow && shadow?.enabled && layer.rotation !== 0) {
        const radians = layer.rotation * Math.PI / 180;
        isolated.shadow.offsetX = shadow.offsetX * Math.cos(radians) + shadow.offsetY * Math.sin(radians);
        isolated.shadow.offsetY = -shadow.offsetX * Math.sin(radians) + shadow.offsetY * Math.cos(radians);
      }
      isolated.set({
        left: 0,
        top: 0,
        angle: 0,
        opacity: 1,
        visible: true,
        selectable: false,
        evented: false,
        globalCompositeOperation: 'source-over',
      });
      const blended = new IsolatedLayerEffectsGroup([isolated], {
        ...baseOptions(layer),
        left: layer.x - positionOffsetX,
        top: layer.y - positionOffsetY,
        shadow: null,
        objectCaching: true,
        subTargetCheck: false,
        interactive: false,
      }) as IsolatedLayerEffectsGroup & StudioObject;
      blended.studioEffectPadding = isolated.studioEffectPadding;
      blended.studioGeometryWidth = layer.width;
      blended.studioGeometryHeight = layer.height;
      blended.studioPositionOffsetX = positionOffsetX;
      blended.studioPositionOffsetY = positionOffsetY;
      object = blended;
    } else {
      object = isolated;
    }
  }
  object.layerId = layer.id;
  return object;
}

/**
 * クリッピングマスクの基底レイヤー形状。Photoshop 同様、画像は不透明ピクセル（アルファ）の形、
 * 線のみバウンディングボックス近似。fabric の clipPath は destination-in 合成なので
 * FabricImage を渡せばアルファがそのままマスクになる。
 */
async function clipObjectFor(base: Layer): Promise<FabricObject> {
  const common = { left: base.x, top: base.y, angle: base.rotation, absolutePositioned: true } as const;
  if (base.type === 'image') {
    try {
      const element = await loadAssetImage(base.assetId);
      const image = fabricImageForLayer(base, element, common);
      image.studioOutline = undefined;
      return image;
    } catch {
      return new Rect({ ...common, width: base.width, height: base.height });
    }
  }
  if (base.type === 'rectangle') {
    return new Rect({ ...common, width: base.width, height: base.height, rx: base.cornerRadius, ry: base.cornerRadius });
  }
  if (base.type === 'ellipse') {
    return new Ellipse({ ...common, rx: base.width / 2, ry: base.height / 2 });
  }
  if (base.type === 'shape') {
    return new Polygon(fabricShapePoints(base), common);
  }
  if (base.type === 'path') {
    const path = new FabricPath(base.path, {
      ...common,
      left: base.x - base.strokeWidth / 2,
      top: base.y - base.strokeWidth / 2,
      scaleX: base.pathBounds.width > 0 ? base.width / base.pathBounds.width : 1,
      scaleY: base.pathBounds.height > 0 ? base.height / base.pathBounds.height : 1,
      fill: base.fill ? '#000' : null,
      fillRule: base.fillRule,
      stroke: '#000',
      strokeWidth: base.strokeWidth,
      strokeLineCap: base.strokeLineCap,
      strokeLineJoin: base.strokeLineJoin,
      strokeUniform: true,
    });
    return path;
  }
  if (base.type === 'text') {
    if (base.writingMode === 'vertical') {
      const vertical = new VerticalText({ ...common, width: base.width, height: base.height, objectCaching: false });
      vertical.studioLayer = base;
      vertical.text = base.text;
      return vertical;
    }
    const textbox = new StyledTextbox(base.text, {
      ...common,
      width: base.width,
      fontFamily: canvasFontFamily(base.fontFamily),
      fontSize: base.fontSize,
      fontWeight: base.fontWeight,
      lineHeight: base.lineHeight,
      charSpacing: studioCharSpacing(base),
      textAlign: base.textAlign,
      fill: '#000',
      objectCaching: false,
    });
    textbox.studioLayer = { ...base, strokes: undefined, outerGlow: undefined, dropShadow: undefined, gradient: undefined };
    const styles = fabricStylesFromTextLayer(textbox.studioLayer);
    if (styles) textbox.styles = styles;
    return textbox;
  }
  return new Rect({ ...common, width: base.width, height: base.height });
}

async function attachClipMasks(page: DesignPage, objects: Array<StudioObject | undefined>) {
  await Promise.all(page.layerOrder.map(async (id, index) => {
    const layer = page.layers[id];
    const object = objects[index];
    if (!layer?.clipToBelow || !object) return;
    const base = clipBaseFor(page, id);
    if (base) object.clipPath = await clipObjectFor(base);
  }));
}

function layerIdsFromSelection(target?: FabricObject | null): string[] {
  if (!target) return [];
  if (target instanceof ActiveSelection) {
    return target.getObjects().map((item) => (item as StudioObject).layerId).filter(Boolean) as string[];
  }
  const id = (target as StudioObject).layerId;
  return id ? [id] : [];
}

type TransformSnapshot = Pick<FabricObject,
  'left' | 'top' | 'scaleX' | 'scaleY' | 'skewX' | 'skewY' | 'angle' | 'flipX' | 'flipY'>;

function transformSnapshot(object: FabricObject): TransformSnapshot {
  return {
    left: object.left,
    top: object.top,
    scaleX: object.scaleX,
    scaleY: object.scaleY,
    skewX: object.skewX,
    skewY: object.skewY,
    angle: object.angle,
    flipX: object.flipX,
    flipY: object.flipY,
  };
}

/** groupIdを含む複数選択は、回転済みレイヤーへskewを発生させないよう均等拡縮だけ許可する。 */
function configureSelectionScaling(canvas: Canvas, page: DesignPage, layerIds: readonly string[]): void {
  const grouped = layerIds.length > 1 && layerIds.some((id) => Boolean(page.layers[id]?.groupId));
  const blocked = hasLockedGroupMember(page, layerIds)
    || layerIds.some((id) => Boolean(page.layers[id]?.locked));
  canvas.uniformScaling = grouped;
  canvas.uniScaleKey = grouped ? null : 'shiftKey';
  const active = canvas.getActiveObject();
  if (active) {
    active.set({
      lockMovementX: blocked,
      lockMovementY: blocked,
      lockRotation: blocked,
      lockScalingX: blocked,
      lockScalingY: blocked,
    });
  }
}

/** Fabricが文字挿入・削除に合わせて移動した行/桁スタイルを、保存用の通しindexへ戻す。 */
function textMetadataFromFabric(object: StudioObject, text: string, layer: TextLayer, scaleY: number) {
  const fabricStyles = (object as unknown as {
    styles?: Record<number, Record<number, StudioFabricCharStyle>>;
  }).styles ?? {};
  const charSizes: Record<string, number> = {};
  const charStyles: NonNullable<TextLayer['charStyles']> = {};
  let globalBase = 0;
  text.split('\n').forEach((line, lineIndex) => {
    const count = splitGraphemes(line).length;
    for (let charIndex = 0; charIndex < count; charIndex += 1) {
      const style = fabricStyles[lineIndex]?.[charIndex];
      if (!style) continue;
      const key = String(globalBase + charIndex);
      if (typeof style.fontSize === 'number') {
        const size = clamp(style.fontSize * scaleY, TEXT_LIMITS.fontSize.min, TEXT_LIMITS.fontSize.max);
        const scaledBase = clamp(layer.fontSize * scaleY, TEXT_LIMITS.fontSize.min, TEXT_LIMITS.fontSize.max);
        if (size !== scaledBase) charSizes[key] = size;
      }
      const entry: NonNullable<TextLayer['charStyles']>[string] = {};
      if (typeof style.fill === 'string' && style.fill !== layer.fill) entry.fill = style.fill;
      const weight = typeof style.fontWeight === 'number' ? style.fontWeight : Number(style.fontWeight);
      if (Number.isInteger(weight) && weight >= 100 && weight <= 900 && weight !== layer.fontWeight) {
        entry.fontWeight = weight;
      }
      if (Object.keys(entry).length) charStyles[key] = entry;
    }
    globalBase += count + 1;
  });
  return { charSizes, charStyles };
}

function patchFromObject(object: StudioObject, layer: Layer): Record<string, unknown> {
  const scaleX = Math.abs(object.scaleX ?? 1);
  const scaleY = Math.abs(object.scaleY ?? 1);
  const geometryWidth = object.studioGeometryWidth ?? object.width;
  const geometryHeight = object.studioGeometryHeight ?? object.height;
  const patch: Record<string, unknown> = {
    x: (object.left ?? layer.x) + (object.studioPositionOffsetX ?? 0),
    y: (object.top ?? layer.y) + (object.studioPositionOffsetY ?? 0),
    width: Math.max(layer.type === 'line' || layer.type === 'path' ? 0 : 1, geometryWidth * scaleX),
    height: Math.max(layer.type === 'line' || layer.type === 'path' ? 0 : 1, geometryHeight * scaleY),
    rotation: object.angle ?? 0,
  };
  if (layer.type === 'text') {
    const text = (object as unknown as { text?: string }).text ?? layer.text;
    patch.text = text;
    patch.fontSize = clamp(layer.fontSize * scaleY, TEXT_LIMITS.fontSize.min, TEXT_LIMITS.fontSize.max);
    patch.width = Math.max(1, geometryWidth * scaleX);
    const editedKerning = text !== layer.text ? remapTextMetadataForEdit(layer, text).kerning : layer.kerning;
    if (text !== layer.text || (scaleY !== 1 && editedKerning)) {
      patch.kerning = Object.fromEntries(Object.entries(editedKerning ?? {})
        .map(([key, value]) => [key, clamp(value * scaleY, TEXT_LIMITS.kerning.min, TEXT_LIMITS.kerning.max)]));
    }
    const styled = object as unknown as { studioKernDirty?: boolean; studioSizesDirty?: boolean; studioLayer?: TextLayer };
    if (styled.studioKernDirty) {
      patch.kerning = styled.studioLayer?.kerning ?? {};
      styled.studioKernDirty = false;
    }
    if (layer.writingMode !== 'vertical' && object instanceof StyledTextbox) {
      const metadata = textMetadataFromFabric(object, text, layer, scaleY);
      if (layer.charSizes || Object.keys(metadata.charSizes).length || styled.studioSizesDirty) {
        patch.charSizes = metadata.charSizes;
      }
      if (layer.charStyles || Object.keys(metadata.charStyles).length) patch.charStyles = metadata.charStyles;
      styled.studioSizesDirty = false;
    } else {
      if (scaleY !== 1 && layer.charSizes) {
        patch.charSizes = Object.fromEntries(Object.entries(layer.charSizes)
          .map(([key, value]) => [key, clamp(value * scaleY, TEXT_LIMITS.fontSize.min, TEXT_LIMITS.fontSize.max)]));
      }
      if (layer.charStyles) patch.charStyles = layer.charStyles;
    }
  }
  return patch;
}

export function CanvasStage({ document }: { document: DesignPage }) {
  const canvasElement = useRef<HTMLCanvasElement>(null);
  const frameElement = useRef<HTMLDivElement>(null);
  const fabricCanvas = useRef<Canvas | null>(null);
  const generation = useRef(0);
  const syncingSelection = useRef(false);
  const pinchAnchor = useRef<{ docX: number; docY: number; clientX: number; clientY: number } | null>(null);
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const setSelectedIds = useEditorStore((state) => state.setSelectedIds);
  const setTextSelection = useEditorStore((state) => state.setTextSelection);
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const addLayer = useEditorStore((state) => state.addLayer);
  const addPathLayer = useEditorStore((state) => state.addPathLayer);
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const shapeKind = useEditorStore((state) => state.shapeKind);
  const zoom = useEditorStore((state) => state.zoom);
  const setZoom = useEditorStore((state) => state.setZoom);
  const brushColor = useEditorStore((state) => state.brushColor);
  const brushWidth = useEditorStore((state) => state.brushWidth);
  const documentRef = useRef(document);
  const toolRef = useRef(tool);
  const zoomRef = useRef(zoom);
  const shapeKindRef = useRef(shapeKind);
  const brushColorRef = useRef(brushColor);
  const brushWidthRef = useRef(brushWidth);
  const pendingTextEditRef = useRef(false);
  const draftRef = useRef<{ tool: DraftTool; shapeKind: ShapeKind; startX: number; startY: number; startClientX: number; startClientY: number; geometry: DraftGeometry; ghost: FabricObject } | null>(null);
  documentRef.current = document;
  toolRef.current = tool;
  zoomRef.current = zoom;
  shapeKindRef.current = shapeKind;
  brushColorRef.current = brushColor;
  brushWidthRef.current = brushWidth;

  useEffect(() => {
    if (!canvasElement.current) return;
    const canvas = new Canvas(canvasElement.current, {
      preserveObjectStacking: true,
      selection: true,
      backgroundColor: document.canvas.background,
      fireRightClick: true,
      stopContextMenu: true,
      // Shift を押している間だけ縦横比を維持してリサイズ（uniScaleKey 既定 = shiftKey）
      uniformScaling: false,
    });
    canvas.lowerCanvasEl.removeAttribute('aria-label');
    canvas.lowerCanvasEl.setAttribute('aria-hidden', 'true');
    canvas.upperCanvasEl.setAttribute('role', 'application');
    canvas.upperCanvasEl.setAttribute('aria-label', `${documentRef.current.name}の編集キャンバス`);
    canvas.upperCanvasEl.setAttribute('tabindex', '0');
    fabricCanvas.current = canvas;
    const pencilBrush = new PencilBrush(canvas);
    pencilBrush.color = brushColorRef.current;
    pencilBrush.width = brushWidthRef.current;
    pencilBrush.decimate = 1;
    pencilBrush.strokeLineCap = 'round';
    pencilBrush.strokeLineJoin = 'round';
    canvas.freeDrawingBrush = pencilBrush;

    canvas.on('path:created', (event) => {
      const path = event.path as FabricPath;
      canvas.remove(path);
      if (toolRef.current !== 'brush') return;
      if (path.path.length > 5_000) {
        useEditorStore.getState().notify('線が複雑すぎます。短いストロークに分けてください');
        return;
      }
      const round = (value: number) => Math.round(value * 1_000) / 1_000;
      const commands = path.path.map((command) => command.map((value, index) => (
        index === 0 ? value : round(value as number)
      ))) as PathLayer['path'];
      const strokeWidth = path.strokeWidth || brushWidthRef.current;
      const pathBounds = {
        x: round(path.pathOffset.x - path.width / 2),
        y: round(path.pathOffset.y - path.height / 2),
        width: round(path.width),
        height: round(path.height),
      };
      void addPathLayer({
        x: round((path.left ?? pathBounds.x) + strokeWidth / 2),
        y: round((path.top ?? pathBounds.y) + strokeWidth / 2),
        width: pathBounds.width,
        height: pathBounds.height,
        path: commands,
        pathBounds,
        stroke: typeof path.stroke === 'string' ? path.stroke : brushColorRef.current,
        strokeWidth,
      });
      canvas.requestRenderAll();
    });

    const syncSelection = (event: any) => {
      if (syncingSelection.current) return;
      // selection:updated の selected は今回追加された差分だけなので、常に現在のActiveObjectから全件取る。
      const ids = layerIdsFromSelection(canvas.getActiveObject() ?? event.target);
      const current = useEditorStore.getState().selectedIds;
      if (ids.length !== current.length || ids.some((id, index) => id !== current[index])) {
        setSelectedIds(ids, { expandGroups: !(event.e?.metaKey || event.e?.ctrlKey) });
      }
    };
    canvas.on('selection:created', syncSelection);
    canvas.on('selection:updated', syncSelection);
    canvas.on('selection:cleared', () => {
      configureSelectionScaling(canvas, documentRef.current, []);
      if (!syncingSelection.current && useEditorStore.getState().selectedIds.length) setSelectedIds([]);
    });

    // commitの直前にはFabric側の座標が変わっているため、拒否時に見た目も確実に巻き戻せるよう保持する。
    const transformSnapshots = new WeakMap<FabricObject, TransformSnapshot>();
    canvas.on('before:transform', (event: any) => {
      const target = (event.transform?.target ?? event.target) as FabricObject | undefined;
      if (target) transformSnapshots.set(target, transformSnapshot(target));
    });

    const syncTextSelection = (event: any) => {
      const target = event.target as StyledTextbox | undefined;
      const layerId = (target as StudioObject | undefined)?.layerId;
      if (!target || !layerId) return;
      setTextSelection({
        layerId,
        start: Math.max(0, target.selectionStart ?? 0),
        end: Math.max(0, target.selectionEnd ?? 0),
      });
    };
    canvas.on('text:selection:changed', syncTextSelection);
    canvas.on('text:editing:entered', syncTextSelection);

    const commit = async (event: any, isTransform: boolean) => {
      const target = event.target as StudioObject | ActiveSelection | undefined;
      if (!target) return;
      const ids = layerIdsFromSelection(target);
      const page = documentRef.current;
      if (isTransform && (hasLockedGroupMember(page, ids) || ids.some((id) => page.layers[id]?.locked))) {
        const snapshot = transformSnapshots.get(target);
        if (snapshot) target.set(snapshot);
        target.setCoords();
        canvas.requestRenderAll();
        useEditorStore.getState().notify('ロック中のレイヤーを含むグループは変形できません');
        return;
      }
      let objects: StudioObject[];
      if (target instanceof ActiveSelection) {
        // onDeselectはActiveSelectionを空にするため、参照を先に保持する。
        objects = target.getObjects() as StudioObject[];
        syncingSelection.current = true;
        canvas.discardActiveObject();
        syncingSelection.current = false;
        setSelectedIds(ids);
      } else objects = [target];
      const patches = objects.flatMap((object) => {
        const id = object.layerId;
        const layer = id ? documentRef.current.layers[id] : undefined;
        if (!id || !layer || layer.locked) return [];
        return [{ layerId: id, patch: patchFromObject(object, layer) }];
      });
      if (patches.length) await applyCommands([{
        type: 'layer.patchMany', pageId: documentRef.current.id, patches,
      }], objects.map((item) => item.layerId!).filter(Boolean));
    };
    canvas.on('object:modified', (event) => { void commit(event, true); });
    canvas.on('text:editing:exited', (event) => { void commit(event, false); });

    const cancelDraft = () => {
      const draft = draftRef.current;
      if (!draft) return;
      canvas.remove(draft.ghost);
      canvas.requestRenderAll();
      draftRef.current = null;
    };

    let panState: { x: number; y: number; left: number; top: number; container: HTMLElement } | null = null;
    canvas.on('mouse:down', (event: any) => {
      const currentTool = toolRef.current;
      if (currentTool === 'hand') {
        const container = canvas.upperCanvasEl.closest('.workspace-scroll') as HTMLElement | null;
        if (container) {
          panState = { x: event.e.clientX, y: event.e.clientY, left: container.scrollLeft, top: container.scrollTop, container };
          canvas.defaultCursor = 'grabbing';
          event.e.preventDefault();
        }
        return;
      }
      // 既存レイヤー（背景など）の上でも描画を開始できるよう、event.target は見ない
      if (!isDraftTool(currentTool)) return;
      const point = canvas.getScenePoint(event.e);
      const geometry: DraftGeometry = { x: point.x, y: point.y, width: 0, height: 0 };
      const ghost = buildGhost(currentTool, shapeKindRef.current, geometry);
      canvas.add(ghost);
      draftRef.current = {
        tool: currentTool,
        shapeKind: shapeKindRef.current,
        startX: point.x,
        startY: point.y,
        startClientX: event.e.clientX,
        startClientY: event.e.clientY,
        geometry,
        ghost,
      };
    });
    canvas.on('mouse:move', (event: any) => {
      if (panState) {
        panState.container.scrollLeft = panState.left - (event.e.clientX - panState.x);
        panState.container.scrollTop = panState.top - (event.e.clientY - panState.y);
        return;
      }
      const draft = draftRef.current;
      if (!draft) return;
      const point = canvas.getScenePoint(event.e);
      const geometry = draftGeometry(draft.tool, draft.startX, draft.startY, point.x, point.y, Boolean(event.e.shiftKey));
      draft.geometry = geometry;
      canvas.remove(draft.ghost);
      draft.ghost = buildGhost(draft.tool, draft.shapeKind, geometry);
      canvas.add(draft.ghost);
      canvas.requestRenderAll();
    });
    canvas.on('mouse:up', (event: any) => {
      if (panState) {
        panState = null;
        canvas.defaultCursor = toolRef.current === 'hand' ? 'grab' : 'default';
        return;
      }
      const draft = draftRef.current;
      if (!draft) return;
      canvas.remove(draft.ghost);
      draftRef.current = null;
      const dragDistance = Math.hypot(event.e.clientX - draft.startClientX, event.e.clientY - draft.startClientY);
      const isShape = draft.tool === 'shape';
      if (dragDistance < 5) {
        const size = defaultLayerSize(draft.tool, draft.shapeKind);
        void addLayer(draft.tool, {
          x: draft.startX - size.width / 2,
          y: draft.startY - size.height / 2,
          width: size.width,
          height: size.height,
          shape: isShape ? draft.shapeKind : undefined,
        });
      } else {
        const minSize = draft.tool === 'line' ? 0 : 1;
        void addLayer(draft.tool, {
          x: draft.geometry.x,
          y: draft.geometry.y,
          width: Math.max(draft.geometry.width, minSize),
          height: Math.max(draft.geometry.height, minSize),
          flipY: draft.tool === 'line' ? draft.geometry.flipY : undefined,
          shape: isShape ? draft.shapeKind : undefined,
        });
      }
      if (draft.tool === 'text') pendingTextEditRef.current = true;
      setTool('select');
      canvas.requestRenderAll();
    });

    // テキスト編集中のショートカット: ⌘+Enter で確定 / Option+←→ でカーソル位置のペアカーニング / Escape でドラッグ中の描画をキャンセル
    const onEditingKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && draftRef.current) {
        event.preventDefault();
        event.stopPropagation();
        cancelDraft();
        return;
      }
      const active = canvas.getActiveObject() as (StyledTextbox & { isEditing?: boolean; hiddenTextarea?: HTMLTextAreaElement; selectionStart?: number; selectionEnd?: number; exitEditing?: () => void }) | null;
      if (!active || !active.isEditing || event.target !== active.hiddenTextarea) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        active.exitEditing?.();
        canvas.requestRenderAll();
        return;
      }
      // ⌘+Shift+> / < : 選択した文字だけサイズを増減（Photoshop 準拠、⌥併用で±10）
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && (event.code === 'Period' || event.code === 'Comma' || event.key === '>' || event.key === '<')) {
        const start = active.selectionStart ?? 0;
        const end = active.selectionEnd ?? 0;
        const layer = active.studioLayer;
        if (layer && end > start) {
          event.preventDefault();
          event.stopPropagation();
          const graphemes = splitGraphemes(layer.text);
          const delta = ((event.code === 'Period' || event.key === '>') ? 1 : -1) * (event.altKey ? 10 : 2);
          const charSizes = { ...(layer.charSizes ?? {}) };
          for (let index = start; index < end; index += 1) {
            if (graphemes[index] === '\n') continue;
            const key = String(index);
            const current = charSizes[key] ?? layer.fontSize;
            const next = clamp(current + delta, TEXT_LIMITS.fontSize.min, TEXT_LIMITS.fontSize.max);
            if (next === layer.fontSize) delete charSizes[key];
            else charSizes[key] = next;
          }
          active.studioLayer = { ...layer, charSizes };
          active.studioSizesDirty = true;
          (active as unknown as { styles: unknown }).styles = fabricStylesFromTextLayer(active.studioLayer) ?? {};
          active.initDimensions();
          active.setCoords();
          active.dirty = true; // studioLayer 直接変更はビットマップキャッシュを無効化しないため
          canvas.requestRenderAll();
        }
        return;
      }
      if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      const layer = active.studioLayer;
      if (!layer || (active.selectionStart ?? 0) !== (active.selectionEnd ?? 0)) return;
      const caret = active.selectionStart ?? 0;
      if (caret <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      const step = Math.max(0.5, Math.round(layer.fontSize * 0.02 * 2) / 2)
        * (event.shiftKey ? 5 : 1)
        * (event.key === 'ArrowRight' ? 1 : -1);
      const key = String(caret - 1);
      const kerning = { ...(layer.kerning ?? {}) };
      const next = clamp((kerning[key] ?? 0) + step, TEXT_LIMITS.kerning.min, TEXT_LIMITS.kerning.max);
      if (next === 0) delete kerning[key];
      else kerning[key] = next;
      active.studioLayer = { ...layer, kerning };
      active.studioKernDirty = true;
      if (!active.charSpacing) active.charSpacing = 0.0001; // 1文字ずつ描画させる
      active.initDimensions();
      active.setCoords();
      active.dirty = true; // studioLayer 直接変更はビットマップキャッシュを無効化しないため
      canvas.requestRenderAll();
    };
    window.addEventListener('keydown', onEditingKeyDown, true);

    // ピンチ（トラックパッド）＝ ctrl+wheel。カーソル位置を支点にズームする。
    const scrollContainer = canvas.upperCanvasEl.closest('.workspace-scroll') as HTMLElement | null;
    const anchorFromPointer = (clientX: number, clientY: number) => {
      const frame = frameElement.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      const currentZoom = zoomRef.current;
      pinchAnchor.current = {
        docX: (clientX - rect.left) / currentZoom,
        docY: (clientY - rect.top) / currentZoom,
        clientX,
        clientY,
      };
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return; // 2本指スクロールはネイティブのパンに任せる
      event.preventDefault();
      anchorFromPointer(event.clientX, event.clientY);
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.01));
      setZoom(zoomRef.current * factor);
    };
    let gestureBaseZoom = 1;
    const onGestureStart = (event: any) => {
      event.preventDefault();
      gestureBaseZoom = zoomRef.current;
    };
    const onGestureChange = (event: any) => {
      event.preventDefault();
      anchorFromPointer(event.clientX, event.clientY);
      setZoom(gestureBaseZoom * event.scale);
    };
    scrollContainer?.addEventListener('wheel', onWheel, { passive: false });
    scrollContainer?.addEventListener('gesturestart', onGestureStart as EventListener, { passive: false });
    scrollContainer?.addEventListener('gesturechange', onGestureChange as EventListener, { passive: false });

    // 可変フォントは unicode-range 分割されているため、初回描画時は該当グリフの
    // サブセットがまだ未取得のことがある。読み込み完了ごとに寸法を再計測して再描画する。
    const onFontsChanged = () => {
      canvas.getObjects().forEach((object) => {
        (object as unknown as { initDimensions?: () => void }).initDimensions?.();
        object.setCoords();
      });
      canvas.requestRenderAll();
    };
    // `document` はこのコンポーネントの props（DesignPage）でシャドウされているため window 経由で参照する
    window.document.fonts.addEventListener('loadingdone', onFontsChanged);

    return () => {
      generation.current += 1;
      window.removeEventListener('keydown', onEditingKeyDown, true);
      window.document.fonts.removeEventListener('loadingdone', onFontsChanged);
      scrollContainer?.removeEventListener('wheel', onWheel);
      scrollContainer?.removeEventListener('gesturestart', onGestureStart as EventListener);
      scrollContainer?.removeEventListener('gesturechange', onGestureChange as EventListener);
      fabricCanvas.current = null;
      canvas.dispose();
    };
  }, []);

  // ピンチの支点をズーム反映後のレイアウトでスクロール位置に変換する
  useLayoutEffect(() => {
    const anchor = pinchAnchor.current;
    if (!anchor) return;
    pinchAnchor.current = null;
    const frame = frameElement.current;
    const container = frame?.closest('.workspace-scroll') as HTMLElement | null;
    if (!frame || !container) return;
    const rect = frame.getBoundingClientRect();
    container.scrollLeft += rect.left + anchor.docX * zoom - anchor.clientX;
    container.scrollTop += rect.top + anchor.docY * zoom - anchor.clientY;
  }, [zoom]);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    // 描画ツール中はレイヤーへのヒット判定を止め、全面背景の上でも図形を描けるようにする
    canvas.isDrawingMode = tool === 'brush';
    if (canvas.freeDrawingBrush) {
      canvas.freeDrawingBrush.color = brushColor;
      canvas.freeDrawingBrush.width = brushWidth;
    }
    canvas.skipTargetFind = tool === 'hand' || tool === 'brush' || isDraftTool(tool);
    canvas.selection = tool === 'select';
    canvas.defaultCursor = tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
    if ((isDraftTool(tool) || tool === 'brush') && canvas.getActiveObject()) canvas.discardActiveObject();
    canvas.requestRenderAll();
  }, [brushColor, brushWidth, tool]);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    canvas.upperCanvasEl.setAttribute('aria-label', `${document.name}の編集キャンバス`);
    const currentGeneration = ++generation.current;
    const render = async () => {
      syncingSelection.current = true;
      canvas.discardActiveObject();
      canvas.clear();
      canvas.backgroundColor = document.canvas.background;
      const currentZoom = zoomRef.current;
      canvas.setDimensions({ width: document.canvas.width * currentZoom, height: document.canvas.height * currentZoom });
      canvas.setZoom(currentZoom);
      const objects = await Promise.all(document.layerOrder.map(async (id) => {
        const layer = document.layers[id];
        return layer ? objectFromLayer(layer) : undefined;
      }));
      if (currentGeneration !== generation.current) { syncingSelection.current = false; return; }
      await attachClipMasks(document, objects);
      if (currentGeneration !== generation.current) { syncingSelection.current = false; return; }
      const existing = objects.filter(Boolean) as StudioObject[];
      existing.forEach((object) => canvas.add(object));
      const selected = existing.filter((object) => object.layerId && selectedIds.includes(object.layerId));
      if (selected.length === 1) {
        canvas.setActiveObject(selected[0]!);
        if (pendingTextEditRef.current) {
          pendingTextEditRef.current = false;
          const textbox = selected[0] as StudioObject & { enterEditing?: () => void; selectAll?: () => void };
          if (textbox.enterEditing) {
            textbox.enterEditing();
            textbox.selectAll?.();
          }
        }
      } else if (selected.length > 1) canvas.setActiveObject(new ActiveSelection(selected, { canvas }));
      configureSelectionScaling(canvas, document, selectedIds);
      canvas.requestRenderAll();
      syncingSelection.current = false;
    };
    void render();
  }, [document]);

  // ズームはオブジェクトを作り直さず、キャンバス寸法と viewport の倍率だけ更新する（ピンチ操作を軽くする）
  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const page = documentRef.current;
    canvas.setDimensions({ width: page.canvas.width * zoom, height: page.canvas.height * zoom });
    canvas.setZoom(zoom);
    // fabric v6 の setZoom はコントロール座標(oCoords)を更新しないため明示的に再計算する
    canvas.getObjects().forEach((object) => object.setCoords());
    canvas.getActiveObject()?.setCoords();
    canvas.requestRenderAll();
  }, [zoom]);

  useEffect(() => {
    const canvas = fabricCanvas.current;
    if (!canvas) return;
    const objects = canvas.getObjects() as StudioObject[];
    const selected = objects.filter((object) => object.layerId && selectedIds.includes(object.layerId));
    const activeIds = layerIdsFromSelection(canvas.getActiveObject());
    if (activeIds.length === selectedIds.length && activeIds.every((id, index) => id === selectedIds[index])) return;
    syncingSelection.current = true;
    canvas.discardActiveObject();
    if (selected.length === 1) canvas.setActiveObject(selected[0]!);
    else if (selected.length > 1) canvas.setActiveObject(new ActiveSelection(selected, { canvas }));
    configureSelectionScaling(canvas, documentRef.current, selectedIds);
    canvas.requestRenderAll();
    syncingSelection.current = false;
  }, [selectedIds]);

  return (
    <div ref={frameElement} className={`canvas-frame ${tool === 'hand' ? 'is-hand' : ''}`} style={{ width: document.canvas.width * zoom, height: document.canvas.height * zoom }}>
      <canvas ref={canvasElement} aria-label={`${document.name}の編集キャンバス`} />
    </div>
  );
}
