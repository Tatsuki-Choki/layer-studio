import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  ActiveSelection,
  Canvas,
  Ellipse,
  FabricImage,
  FabricObject,
  filters,
  Gradient,
  Line,
  Polygon,
  Rect,
  Textbox,
} from 'fabric';
import { hasImageAdjustments, imageAdjustmentsMatrix, shapePoints, type DesignPage, type Layer, type LayerType, type ShapeKind, type ShapeLayer, type TextLayer } from '@layer-studio/core';
import { studioApi } from '../lib/api';
import { canvasFontFamily, defaultLayerSize, defaultShapeSize } from '../lib/model';
import { useEditorStore, type EditorTool } from '../store/editor-store';

/** ドラッグで描画できるツール（画像除く全レイヤー種＝ addLayer が受け付ける集合と一致） */
type DraftTool = Exclude<LayerType, 'image'>;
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

type StudioObject = FabricObject & { layerId?: string };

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
 * fabric は charSpacing が 0 だと行をまとめて 1 回で描くため、
 * ペアカーニングがあるときは極小値を入れて 1 文字ずつの描画パスを強制する。
 */
function studioCharSpacing(layer: TextLayer): number {
  const tracking = layer.fontSize ? (layer.letterSpacing / layer.fontSize) * 1000 : 0;
  if (tracking !== 0) return tracking;
  return layer.kerning && Object.keys(layer.kerning).length ? 0.0001 : 0;
}

/** charSizes（通しindex→px）を fabric の per-char styles 形式（元の行/桁）へ変換する */
function fabricStylesFromCharSizes(layer: TextLayer): Record<number, Record<number, { fontSize: number }>> | undefined {
  const charSizes = layer.charSizes;
  if (!charSizes || !Object.keys(charSizes).length) return undefined;
  const styles: Record<number, Record<number, { fontSize: number }>> = {};
  const lines = layer.text.split('\n');
  let base = 0;
  lines.forEach((line, lineIndex) => {
    const count = Array.from(line).length;
    for (let charIndex = 0; charIndex < count; charIndex += 1) {
      const size = charSizes[String(base + charIndex)];
      if (size !== undefined) (styles[lineIndex] ??= {})[charIndex] = { fontSize: size };
    }
    base += count + 1;
  });
  return styles;
}

function gradientCoords(angle: number) {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.cos(radians) / 2;
  const dy = Math.sin(radians) / 2;
  return { x1: 0.5 - dx, y1: 0.5 - dy, x2: 0.5 + dx, y2: 0.5 + dy };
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

/** Photoshop 風レイヤースタイル（光彩・シャドウ・多重境界線）を共通の描画順で適用する。 */
function paintTextPasses(object: FabricObject, layer: TextLayer, ctx: CanvasRenderingContext2D, hooks: TextPaintHooks) {
  const scale = deviceScale(object);
  const strokes = (layer.strokes ?? []).filter((stroke) => stroke.width > 0).sort((a, b) => b.width - a.width);
  const widest = strokes[0];

  const silhouette = (color: string, extraStroke = 0) => {
    const width = (widest?.width ?? 0) * 2 + extraStroke;
    if (width > 0) hooks.renderStroke(ctx, color, width);
    hooks.renderFill(ctx, color);
  };

  if (layer.dropShadow?.enabled) {
    const shadow = layer.dropShadow;
    ctx.save();
    ctx.globalAlpha *= shadow.opacity;
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur * scale;
    ctx.shadowOffsetX = shadow.offsetX * scale;
    ctx.shadowOffsetY = shadow.offsetY * scale;
    silhouette(shadow.color);
    ctx.restore();
  }

  if (layer.outerGlow?.enabled) {
    const glow = layer.outerGlow;
    ctx.save();
    ctx.globalAlpha *= glow.opacity;
    ctx.shadowColor = glow.color;
    ctx.shadowBlur = Math.max(glow.blur, 0.5) * scale;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    silhouette(glow.color, Math.max(2, glow.blur / 3));
    ctx.restore();
  }

  for (const stroke of strokes) hooks.renderStroke(ctx, stroke.color, stroke.width * 2);
  hooks.renderFill(ctx);
}

/** 横書きテキスト。Fabric の Textbox にレイヤースタイルの描画パスを重ね、ペアカーニングを送り幅に反映する。 */
class StyledTextbox extends Textbox {
  studioLayer?: TextLayer;
  studioKernDirty = false;
  studioSizesDirty = false;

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
        const previousFill = this.fill;
        this.fill = overrideColor;
        painter._renderTextFill(context);
        this.fill = previousFill;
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

/** 縦書きテキスト。列＝行（右→左）、字送り＝fontSize+letterSpacing。 */
class VerticalText extends FabricObject {
  studioLayer!: TextLayer;
  text = '';

  private charLayout() {
    const layer = this.studioLayer;
    const columns = layer.text.split('\n');
    const columnAdvance = layer.fontSize * layer.lineHeight;
    const align = layer.verticalAlign ?? 'top';
    const kernAt = (globalIndex: number) => layer.kerning?.[String(globalIndex)] ?? 0;
    const chars: Array<{ char: string; x: number; y: number; size: number }> = [];
    let globalBase = 0;
    columns.forEach((column, columnIndex) => {
      const glyphs = Array.from(column);
      const sizes = glyphs.map((_, charIndex) => layer.charSizes?.[String(globalBase + charIndex)] ?? layer.fontSize);
      const advances = sizes.map((size) => size + layer.letterSpacing);
      const gaps = glyphs.map((_, charIndex) => (charIndex === 0 ? 0 : kernAt(globalBase + charIndex - 1)));
      const contentHeight = glyphs.length
        ? advances.reduce((sum, value) => sum + value, 0) + gaps.reduce((sum, value) => sum + value, 0)
        : layer.fontSize + layer.letterSpacing;
      const startY = align === 'center'
        ? (this.height - contentHeight) / 2
        : align === 'bottom'
          ? this.height - contentHeight
          : 0;
      const centerX = this.width - columnAdvance * columnIndex - columnAdvance / 2;
      let cursorY = startY;
      glyphs.forEach((char, charIndex) => {
        cursorY += gaps[charIndex]!;
        chars.push({ char, x: centerX, y: cursorY + advances[charIndex]! / 2, size: sizes[charIndex]! });
        cursorY += advances[charIndex]!;
      });
      globalBase += glyphs.length + 1;
    });
    return chars;
  }

  _render(ctx: CanvasRenderingContext2D) {
    const layer = this.studioLayer;
    const chars = this.charLayout();
    ctx.save();
    ctx.translate(-this.width / 2, -this.height / 2);
    ctx.font = `${layer.fontWeight} ${layer.fontSize}px ${canvasFontFamily(layer.fontFamily)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    let mainFill: string | CanvasGradient = layer.fill;
    if (layer.gradient?.enabled) {
      const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
      const gradient = ctx.createLinearGradient(x1 * this.width, y1 * this.height, x2 * this.width, y2 * this.height);
      gradient.addColorStop(0, layer.gradient.from);
      gradient.addColorStop(1, layer.gradient.to);
      mainFill = gradient;
    }

    const setFont = (size: number) => { ctx.font = `${layer.fontWeight} ${size}px ${canvasFontFamily(layer.fontFamily)}`; };
    const fillAll = (style: string | CanvasGradient) => {
      ctx.fillStyle = style;
      chars.forEach(({ char, x, y, size }) => { setFont(size); ctx.fillText(char, x, y); });
    };
    const strokeAll = (color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      chars.forEach(({ char, x, y, size }) => { setFont(size); ctx.strokeText(char, x, y); });
    };

    paintTextPasses(this, layer, ctx, {
      renderFill: (_context, overrideColor) => fillAll(overrideColor ?? mainFill),
      renderStroke: (_context, color, width) => strokeAll(color, width),
    });

    ctx.restore();
  }
}

function baseOptions(layer: Layer) {
  return {
    left: layer.x,
    top: layer.y,
    angle: layer.rotation,
    opacity: layer.opacity,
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
        objectCaching: false,
      }) as StyledTextbox & StudioObject;
      textbox.editable = !layer.locked;
      textbox.studioLayer = layer;
      const charStyles = fabricStylesFromCharSizes(layer);
      if (charStyles) {
        (textbox as unknown as { styles: unknown }).styles = charStyles;
        textbox.initDimensions();
      }
      if (layer.gradient?.enabled) {
        const { x1, y1, x2, y2 } = gradientCoords(layer.gradient.angle);
        textbox.set('fill', new Gradient({
          type: 'linear',
          gradientUnits: 'percentage',
          coords: { x1, y1, x2, y2 },
          colorStops: [
            { offset: 0, color: layer.gradient.from },
            { offset: 1, color: layer.gradient.to },
          ],
        }));
      }
      object = textbox;
    }
  } else if (layer.type === 'rectangle') {
    object = new Rect({
      ...baseOptions(layer), width: layer.width, height: layer.height,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      rx: layer.cornerRadius, ry: layer.cornerRadius,
    }) as StudioObject;
  } else if (layer.type === 'ellipse') {
    object = new Ellipse({
      ...baseOptions(layer), rx: layer.width / 2, ry: layer.height / 2,
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
    }) as StudioObject;
  } else if (layer.type === 'line') {
    const y1 = layer.flipY ? layer.height : 0;
    const y2 = layer.flipY ? 0 : layer.height;
    object = new Line([0, y1, layer.width, y2], {
      ...baseOptions(layer), stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      strokeLineCap: 'round',
    }) as StudioObject;
  } else if (layer.type === 'shape') {
    object = new Polygon(fabricShapePoints(layer), {
      ...baseOptions(layer),
      fill: layer.fill, stroke: layer.stroke, strokeWidth: layer.strokeWidth,
      strokeLineJoin: 'round',
    }) as StudioObject;
  } else {
    const element = await loadAssetImage(layer.assetId);
    const image = new FabricImage(element, {
      ...baseOptions(layer),
      scaleX: layer.width / Math.max(1, element.naturalWidth),
      scaleY: layer.height / Math.max(1, element.naturalHeight),
    });
    if (hasImageAdjustments(layer.adjustments)) {
      // 書き出し（SVG feColorMatrix）と同じ行列を適用して WYSIWYG を保つ
      image.filters = [new filters.ColorMatrix({ matrix: imageAdjustmentsMatrix(layer.adjustments!) })];
      image.applyFilters();
    }
    object = image as StudioObject;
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
      return new FabricImage(element, {
        ...common,
        scaleX: base.width / Math.max(1, element.naturalWidth),
        scaleY: base.height / Math.max(1, element.naturalHeight),
      });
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
    return textbox;
  }
  return new Rect({ ...common, width: base.width, height: base.height });
}

async function attachClipMasks(page: DesignPage, objects: Array<StudioObject | undefined>) {
  await Promise.all(page.layerOrder.map(async (id, index) => {
    const layer = page.layers[id];
    const object = objects[index];
    if (!layer?.clipToBelow || !object) return;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const baseLayer = page.layers[page.layerOrder[cursor]!];
      if (!baseLayer || baseLayer.clipToBelow) continue;
      object.clipPath = await clipObjectFor(baseLayer);
      return;
    }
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

function patchFromObject(object: StudioObject, layer: Layer): Record<string, unknown> {
  const scaleX = Math.abs(object.scaleX ?? 1);
  const scaleY = Math.abs(object.scaleY ?? 1);
  const patch: Record<string, unknown> = {
    x: object.left ?? layer.x,
    y: object.top ?? layer.y,
    width: Math.max(1, object.width * scaleX),
    height: Math.max(1, object.height * scaleY),
    rotation: object.angle ?? 0,
  };
  if (layer.type === 'text') {
    patch.text = (object as unknown as { text?: string }).text ?? layer.text;
    patch.fontSize = Math.max(6, layer.fontSize * scaleY);
    patch.width = Math.max(1, object.width * scaleX);
    if (scaleY !== 1 && layer.charSizes) {
      patch.charSizes = Object.fromEntries(Object.entries(layer.charSizes)
        .map(([key, value]) => [key, Math.min(1000, Math.max(6, value * scaleY))]));
    }
    if (scaleY !== 1 && layer.kerning) {
      patch.kerning = Object.fromEntries(Object.entries(layer.kerning)
        .map(([key, value]) => [key, Math.min(400, Math.max(-200, value * scaleY))]));
    }
    const styled = object as unknown as { studioKernDirty?: boolean; studioSizesDirty?: boolean; studioLayer?: TextLayer };
    if (styled.studioKernDirty) {
      patch.kerning = styled.studioLayer?.kerning ?? {};
      styled.studioKernDirty = false;
    }
    if (styled.studioSizesDirty) {
      patch.charSizes = styled.studioLayer?.charSizes ?? {};
      styled.studioSizesDirty = false;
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
  const applyCommands = useEditorStore((state) => state.applyCommands);
  const addLayer = useEditorStore((state) => state.addLayer);
  const tool = useEditorStore((state) => state.tool);
  const setTool = useEditorStore((state) => state.setTool);
  const shapeKind = useEditorStore((state) => state.shapeKind);
  const zoom = useEditorStore((state) => state.zoom);
  const setZoom = useEditorStore((state) => state.setZoom);
  const documentRef = useRef(document);
  const toolRef = useRef(tool);
  const zoomRef = useRef(zoom);
  const shapeKindRef = useRef(shapeKind);
  const pendingTextEditRef = useRef(false);
  const draftRef = useRef<{ tool: DraftTool; shapeKind: ShapeKind; startX: number; startY: number; startClientX: number; startClientY: number; geometry: DraftGeometry; ghost: FabricObject } | null>(null);
  documentRef.current = document;
  toolRef.current = tool;
  zoomRef.current = zoom;
  shapeKindRef.current = shapeKind;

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

    const syncSelection = (event: any) => {
      if (syncingSelection.current) return;
      const ids = layerIdsFromSelection(event.selected?.length > 1
        ? new ActiveSelection(event.selected, { canvas })
        : event.selected?.[0] ?? event.target);
      const current = useEditorStore.getState().selectedIds;
      if (ids.length !== current.length || ids.some((id, index) => id !== current[index])) setSelectedIds(ids);
    };
    canvas.on('selection:created', syncSelection);
    canvas.on('selection:updated', syncSelection);
    canvas.on('selection:cleared', () => {
      if (!syncingSelection.current && useEditorStore.getState().selectedIds.length) setSelectedIds([]);
    });

    const commit = async (event: any) => {
      const target = event.target as StudioObject | ActiveSelection | undefined;
      if (!target) return;
      let objects: StudioObject[];
      if (target instanceof ActiveSelection) {
        const ids = layerIdsFromSelection(target);
        syncingSelection.current = true;
        canvas.discardActiveObject();
        syncingSelection.current = false;
        objects = target.getObjects() as StudioObject[];
        setSelectedIds(ids);
      } else objects = [target];
      const commands = objects.flatMap((object) => {
        const id = object.layerId;
        const layer = id ? documentRef.current.layers[id] : undefined;
        if (!id || !layer || layer.locked) return [];
        return [{ type: 'layer.patch' as const, pageId: documentRef.current.id, layerId: id, patch: patchFromObject(object, layer) }];
      });
      if (commands.length) await applyCommands(commands, objects.map((item) => item.layerId!).filter(Boolean));
    };
    canvas.on('object:modified', commit);
    canvas.on('text:editing:exited', commit);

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
        const size = isShape ? defaultShapeSize(draft.shapeKind) : defaultLayerSize(draft.tool);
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
          const graphemes = Array.from(layer.text);
          const delta = ((event.code === 'Period' || event.key === '>') ? 1 : -1) * (event.altKey ? 10 : 2);
          const charSizes = { ...(layer.charSizes ?? {}) };
          for (let index = start; index < end; index += 1) {
            if (graphemes[index] === '\n') continue;
            const key = String(index);
            const current = charSizes[key] ?? layer.fontSize;
            const next = Math.min(1000, Math.max(6, current + delta));
            if (next === layer.fontSize) delete charSizes[key];
            else charSizes[key] = next;
          }
          active.studioLayer = { ...layer, charSizes };
          active.studioSizesDirty = true;
          (active as unknown as { styles: unknown }).styles = fabricStylesFromCharSizes(active.studioLayer) ?? {};
          active.initDimensions();
          active.setCoords();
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
      const next = Math.min(400, Math.max(-200, (kerning[key] ?? 0) + step));
      if (next === 0) delete kerning[key];
      else kerning[key] = next;
      active.studioLayer = { ...layer, kerning };
      active.studioKernDirty = true;
      if (!active.charSpacing) active.charSpacing = 0.0001; // 1文字ずつ描画させる
      active.initDimensions();
      active.setCoords();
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
    canvas.skipTargetFind = tool === 'hand' || isDraftTool(tool);
    canvas.selection = tool === 'select';
    canvas.defaultCursor = tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
    if (isDraftTool(tool) && canvas.getActiveObject()) canvas.discardActiveObject();
    canvas.requestRenderAll();
  }, [tool]);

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
    canvas.requestRenderAll();
    syncingSelection.current = false;
  }, [selectedIds]);

  return (
    <div ref={frameElement} className={`canvas-frame ${tool === 'hand' ? 'is-hand' : ''}`} style={{ width: document.canvas.width * zoom, height: document.canvas.height * zoom }}>
      <canvas ref={canvasElement} aria-label={`${document.name}の編集キャンバス`} />
    </div>
  );
}
