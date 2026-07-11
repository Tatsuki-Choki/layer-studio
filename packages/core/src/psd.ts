/**
 * PSDインポートのプランナー（docs/requirements/psd-import.md）。
 * ag-psd がパースした構造（の必要部分）を受け取り、Layer Studio ドキュメントを組み立てる
 * ための「プラン」を返す。PNGエンコードとアセット登録はサーバー側の仕事。
 *
 * Phase 1: 全レイヤーの個別ラスタライズ（位置・不透明度・表示・クリッピング・グループ保持）
 * Phase 2: テキストと基本シェイプ（矩形・楕円）のネイティブ変換、シャドウ/境界線のマッピング
 *
 * ag-psd に依存しないよう構造的部分型で受けるので、テストは合成データで書ける。
 */

export type PsdPixels = {
  width: number;
  height: number;
  /** RGBA。8bit以外（16/32bit PSD）はサーバー側で8bitへ変換する */
  data: Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array;
};

export type PsdUnitsValue = { units?: string; value?: number } | number;
export type PsdColor = { r?: number; g?: number; b?: number };

export type PsdTextStyle = {
  font?: { name?: string };
  fontSize?: number;
  fillColor?: PsdColor;
  leading?: number;
  tracking?: number;
  fauxBold?: boolean;
};

export type PsdTextInfo = {
  text?: string;
  /** [m00, m01, m10, m11, tx, ty] */
  transform?: number[];
  style?: PsdTextStyle;
  styleRuns?: Array<{ style?: PsdTextStyle }>;
  paragraphStyle?: { justification?: string; autoLeading?: number };
  warp?: { style?: string };
  orientation?: string;
};

type PsdEffectEntry = {
  enabled?: boolean;
  angle?: number;
  distance?: PsdUnitsValue;
  size?: PsdUnitsValue;
  color?: PsdColor;
  opacity?: number;
  fillType?: string;
};

export type PsdEffects = {
  disabled?: boolean;
  dropShadow?: PsdEffectEntry[];
  stroke?: PsdEffectEntry[];
  innerShadow?: PsdEffectEntry[];
  outerGlow?: PsdEffectEntry[] | PsdEffectEntry;
  innerGlow?: PsdEffectEntry[] | PsdEffectEntry;
  bevel?: PsdEffectEntry[] | PsdEffectEntry;
  solidFill?: PsdEffectEntry[];
  gradientOverlay?: PsdEffectEntry[];
  satin?: PsdEffectEntry[] | PsdEffectEntry;
};

export type PsdVectorContent = { type?: string; color?: PsdColor } | undefined;

export type PsdNode = {
  name?: string;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  /** ag-psd は 0..1 に正規化済み */
  opacity?: number;
  fillOpacity?: number;
  hidden?: boolean;
  /** 下のレイヤーでクリップ */
  clipping?: boolean;
  blendMode?: string;
  /** 調整レイヤーの種別（presence で判定） */
  adjustment?: unknown;
  text?: PsdTextInfo;
  /** スマートオブジェクト */
  placedLayer?: unknown;
  effects?: PsdEffects;
  mask?: unknown;
  vectorOrigination?: {
    keyDescriptorList?: Array<{
      keyOriginType?: number;
      keyOriginShapeBBox?: { top?: PsdUnitsValue; left?: PsdUnitsValue; right?: PsdUnitsValue; bottom?: PsdUnitsValue };
      keyOriginRRectRadii?: { topLeft?: PsdUnitsValue; topRight?: PsdUnitsValue; bottomLeft?: PsdUnitsValue; bottomRight?: PsdUnitsValue };
    }>;
  };
  vectorFill?: PsdVectorContent;
  vectorStroke?: { strokeEnabled?: boolean; fillEnabled?: boolean; lineWidth?: PsdUnitsValue; content?: PsdVectorContent };
  children?: PsdNode[];
  imageData?: PsdPixels;
};

export type PsdRoot = {
  width: number;
  height: number;
  children?: PsdNode[];
  /** キャンバス全体の合成結果（「PSD参照」レイヤーに使う） */
  imageData?: PsdPixels;
};

type PsdPlanBase = {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
  clipToBelow: boolean;
  blendMode: 'normal' | 'multiply' | 'screen' | 'overlay';
  /** 同じ値のレイヤー同士を1グループにする。null はグループなし */
  groupKey: string | null;
};

export type PsdPlanShadow = { color: string; offsetX: number; offsetY: number; blur: number; opacity: number };

export type PsdPlanImage = PsdPlanBase & { kind: 'image'; pixels: PsdPixels };

export type PsdPlanText = PsdPlanBase & {
  kind: 'text';
  text: string;
  fontFamily: 'Noto Sans JP' | 'Noto Serif JP';
  fontWeight: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  textAlign: 'left' | 'center' | 'right';
  fill: string;
  writingMode: 'horizontal' | 'vertical';
  strokes: Array<{ color: string; width: number }> | null;
  shadow: PsdPlanShadow | null;
  outerGlow: { color: string; blur: number; opacity: number } | null;
};

export type PsdPlanShape = PsdPlanBase & {
  kind: 'rectangle' | 'ellipse';
  fill: string;
  cornerRadius: number;
  stroke: string | null;
  strokeWidth: number;
  shadow: PsdPlanShadow | null;
};

export type PsdPlanLayer = PsdPlanImage | PsdPlanText | PsdPlanShape;

export type PsdPlan = {
  canvas: { width: number; height: number };
  /** 下から上の順（Layer Studio の layerOrder と同じ） */
  layers: PsdPlanLayer[];
  /** 合成プレビュー。「PSD参照」非表示レイヤーとして添付する */
  reference: PsdPixels | null;
  warnings: string[];
};

export const PSD_MAX_DIMENSION = 32_768;

const BLEND_MAP: Record<string, PsdPlanBase['blendMode']> = {
  normal: 'normal',
  'pass through': 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
};

const clampNumber = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function unitValue(value: PsdUnitsValue | undefined, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  const raw = value?.value;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function colorToHex(color: PsdColor | undefined, fallback: string): string {
  if (!color) return fallback;
  const channel = (value: number | undefined) =>
    clampNumber(Math.round(value ?? 0), 0, 255).toString(16).padStart(2, '0');
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** 明朝系の判定。ヒットしなければゴシック（Noto Sans JP）に寄せる */
const SERIF_FONT_PATTERN = /(mincho|明朝|serif|ryumin|リュウミン|shuei|秀英|yu ?mincho|游明朝|garamond|times|georgia|caslon|didot|baskerville)/i;

const FONT_WEIGHT_PATTERNS: Array<[RegExp, number]> = [
  [/w[- ]?0\b|hairline|thin/i, 100],
  [/w[- ]?1\b|ultra ?light|extra ?light/i, 200],
  [/w[- ]?2\b|w[- ]?3\b|light/i, 300],
  [/w[- ]?4\b|regular|normal|book|roman/i, 400],
  [/w[- ]?5\b|medium/i, 500],
  [/w[- ]?6\b|semi ?bold|demi ?bold|demi/i, 600],
  [/w[- ]?7\b|extra ?bold|w[- ]?8\b/i, 800],
  [/w[- ]?9\b|black|heavy|ultra ?bold/i, 900],
  [/bold/i, 700],
];

export function mapPsdFont(name: string | undefined, fauxBold = false): { fontFamily: 'Noto Sans JP' | 'Noto Serif JP'; fontWeight: number; replaced: boolean } {
  const source = name ?? '';
  const fontFamily = SERIF_FONT_PATTERN.test(source) ? 'Noto Serif JP' : 'Noto Sans JP';
  let fontWeight = 400;
  for (const [pattern, weight] of FONT_WEIGHT_PATTERNS) {
    if (pattern.test(source)) { fontWeight = weight; break; }
  }
  if (fauxBold) fontWeight = clampNumber(fontWeight + 200, 100, 900);
  return { fontFamily, fontWeight, replaced: source.length > 0 };
}

function nodeLabel(node: PsdNode, fallback: string): string {
  const name = node.name?.trim();
  return name && name.length > 0 ? name.slice(0, 120) : fallback;
}

/** Photoshopの角度（0°=右・反時計回り）と距離からオフセットへ */
function shadowFromEffects(effects: PsdEffects | undefined, label: string, warnings: string[]): PsdPlanShadow | null {
  if (!effects || effects.disabled) return null;
  const entry = effects.dropShadow?.find((candidate) => candidate.enabled);
  if (!entry) return null;
  const distance = unitValue(entry.distance, 0);
  const radians = ((entry.angle ?? 120) * Math.PI) / 180;
  const limit = 120;
  const offsetX = clampNumber(-Math.cos(radians) * distance, -limit, limit);
  const offsetY = clampNumber(Math.sin(radians) * distance, -limit, limit);
  if (Math.abs(-Math.cos(radians) * distance) > limit || Math.abs(Math.sin(radians) * distance) > limit) {
    warnings.push(`「${label}」: ドロップシャドウの距離が大きいため${limit}pxに丸めました`);
  }
  return {
    color: colorToHex(entry.color, '#000000'),
    offsetX,
    offsetY,
    blur: clampNumber(unitValue(entry.size, 4), 0, 120),
    opacity: clampNumber(entry.opacity ?? 0.35, 0, 1),
  };
}

function warnUnsupportedEffects(effects: PsdEffects | undefined, label: string, warnings: string[], consumed: Array<keyof PsdEffects>): void {
  if (!effects || effects.disabled) return;
  const labels: Partial<Record<keyof PsdEffects, string>> = {
    innerShadow: 'シャドウ（内側）',
    outerGlow: '光彩（外側）',
    innerGlow: '光彩（内側）',
    bevel: 'ベベルとエンボス',
    solidFill: 'カラーオーバーレイ',
    gradientOverlay: 'グラデーションオーバーレイ',
    satin: 'サテン',
    dropShadow: 'ドロップシャドウ',
    stroke: '境界線',
  };
  for (const key of Object.keys(labels) as Array<keyof PsdEffects>) {
    if (consumed.includes(key)) continue;
    const value = effects[key];
    const entries = Array.isArray(value) ? value : value ? [value] : [];
    if (entries.some((entry) => (entry as PsdEffectEntry).enabled)) {
      warnings.push(`「${label}」: レイヤー効果「${labels[key]}」は未対応のため反映されません`);
    }
  }
}

type TextPlanDetails = Omit<PsdPlanText, keyof PsdPlanBase | 'kind'>;

/** テキストのネイティブ変換。無理なもの（ワープ・回転など）は理由を返してラスタライズに回す */
function planText(node: PsdNode, label: string, warnings: string[]): TextPlanDetails | { fallback: string } {
  const info = node.text!;
  const text = (info.text ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return { fallback: '空のテキスト' };
  // Photoshopのバージョンにより 'none' と 'warpNone' の両表記がある
  const warpStyle = info.warp?.style;
  if (warpStyle && warpStyle !== 'warpNone' && warpStyle !== 'none') return { fallback: 'ワープテキスト' };

  const transform = info.transform;
  const scaleX = transform?.[0] ?? 1;
  const scaleY = transform?.[3] ?? 1;
  if (transform && (Math.abs(transform[1] ?? 0) > 0.01 || Math.abs(transform[2] ?? 0) > 0.01)) {
    return { fallback: '回転・変形の付いたテキスト' };
  }
  if (Math.abs(scaleX - scaleY) > Math.abs(scaleY) * 0.01) {
    warnings.push(`「${label}」: テキストの縦横比変形は再現できないため縦倍率に合わせました`);
  }

  const style: PsdTextStyle = { ...info.style, ...info.styleRuns?.[0]?.style };
  if ((info.styleRuns?.length ?? 0) > 1) {
    warnings.push(`「${label}」: 複数の文字スタイルが混在するため、先頭のスタイルに統一しました`);
  }

  const rawFontSize = style.fontSize ?? 16;
  const fontSize = clampNumber(rawFontSize * Math.abs(scaleY), 6, 1000);
  const { fontFamily, fontWeight } = mapPsdFont(style.font?.name, style.fauxBold === true);
  if (style.font?.name) warnings.push(`「${label}」: フォント「${style.font.name}」を ${fontFamily} に置き換えました（改行位置が変わる場合があります）`);

  const lineHeight = style.leading && rawFontSize > 0
    ? clampNumber(style.leading / rawFontSize, 0.5, 4)
    : clampNumber(info.paragraphStyle?.autoLeading ?? 1.2, 0.5, 4);
  const letterSpacing = clampNumber(((style.tracking ?? 0) / 1000) * fontSize, -20, 100);

  const justification = info.paragraphStyle?.justification ?? 'left';
  const textAlign = justification.startsWith('center') ? 'center' : justification.startsWith('right') ? 'right' : 'left';

  const consumed: Array<keyof PsdEffects> = ['dropShadow'];
  const shadow = shadowFromEffects(node.effects, label, warnings);
  let strokes: PsdPlanText['strokes'] = null;
  const strokeEffect = node.effects && !node.effects.disabled
    ? node.effects.stroke?.find((entry) => entry.enabled)
    : undefined;
  if (strokeEffect) {
    if ((strokeEffect.fillType ?? 'color') === 'color') {
      strokes = [{ color: colorToHex(strokeEffect.color, '#000000'), width: clampNumber(unitValue(strokeEffect.size, 2), 0, 80) }];
      consumed.push('stroke');
    } else {
      warnings.push(`「${label}」: グラデーションの境界線は未対応のため反映されません`);
      consumed.push('stroke');
    }
  }
  let outerGlow: PsdPlanText['outerGlow'] = null;
  if (node.effects && !node.effects.disabled) {
    const glowValue = node.effects.outerGlow;
    const glowEntry = (Array.isArray(glowValue) ? glowValue : glowValue ? [glowValue] : []).find((entry) => entry.enabled);
    if (glowEntry) {
      outerGlow = {
        color: colorToHex(glowEntry.color, '#ffffff'),
        blur: clampNumber(unitValue(glowEntry.size, 8), 0, 120),
        opacity: clampNumber(glowEntry.opacity ?? 0.5, 0, 1),
      };
      consumed.push('outerGlow');
    }
  }
  warnUnsupportedEffects(node.effects, label, warnings, consumed);

  return {
    text,
    fontFamily,
    fontWeight,
    fontSize,
    lineHeight,
    letterSpacing,
    textAlign,
    fill: colorToHex(style.fillColor, '#000000'),
    writingMode: info.orientation === 'vertical' ? 'vertical' : 'horizontal',
    strokes,
    shadow,
    outerGlow,
  };
}

type ShapePlanDetails = Omit<PsdPlanShape, keyof PsdPlanBase | 'kind'> & { kind: 'rectangle' | 'ellipse'; bbox: { x: number; y: number; width: number; height: number } | null };

/** 矩形・角丸矩形・楕円のネイティブ変換。それ以外の形状は理由を返してラスタライズに回す */
function planShape(node: PsdNode, label: string, warnings: string[]): ShapePlanDetails | { fallback: string } {
  const descriptors = node.vectorOrigination?.keyDescriptorList;
  if (!descriptors || descriptors.length !== 1) return { fallback: '複合パスのシェイプ' };
  const descriptor = descriptors[0]!;
  const originType = descriptor.keyOriginType;
  if (originType !== 1 && originType !== 2 && originType !== 5) return { fallback: 'パス形状のシェイプ' };

  const fillContent = node.vectorFill;
  if (!fillContent || (fillContent.type && fillContent.type !== 'color') || !fillContent.color) {
    return { fallback: '単色以外の塗りのシェイプ' };
  }

  let stroke: string | null = null;
  let strokeWidth = 0;
  if (node.vectorStroke?.strokeEnabled) {
    const content = node.vectorStroke.content;
    if (content?.color) {
      stroke = colorToHex(content.color, '#000000');
      strokeWidth = clampNumber(unitValue(node.vectorStroke.lineWidth, 1), 0, 200);
    } else {
      warnings.push(`「${label}」: 単色以外の線は未対応のため省略しました`);
    }
  }

  let cornerRadius = 0;
  if (originType === 2) {
    const radii = descriptor.keyOriginRRectRadii;
    const values = [radii?.topLeft, radii?.topRight, radii?.bottomLeft, radii?.bottomRight].map((value) => unitValue(value, 0));
    cornerRadius = clampNumber(Math.max(...values), 0, 10_000);
    if (new Set(values.map((value) => Math.round(value))).size > 1) {
      warnings.push(`「${label}」: 角丸の半径が角ごとに異なるため最大値で統一しました`);
    }
  }

  const box = descriptor.keyOriginShapeBBox;
  const bbox = box
    ? (() => {
      const left = unitValue(box.left, NaN);
      const top = unitValue(box.top, NaN);
      const right = unitValue(box.right, NaN);
      const bottom = unitValue(box.bottom, NaN);
      return [left, top, right, bottom].every(Number.isFinite) && right - left >= 1 && bottom - top >= 1
        ? { x: left, y: top, width: right - left, height: bottom - top }
        : null;
    })()
    : null;

  const shadow = shadowFromEffects(node.effects, label, warnings);
  warnUnsupportedEffects(node.effects, label, warnings, ['dropShadow']);

  return {
    kind: originType === 5 ? 'ellipse' : 'rectangle',
    fill: colorToHex(fillContent.color, '#cccccc'),
    cornerRadius,
    stroke,
    strokeWidth,
    shadow,
    bbox,
  };
}

export function planPsdImport(psd: PsdRoot): PsdPlan {
  if (!Number.isFinite(psd.width) || !Number.isFinite(psd.height) || psd.width < 1 || psd.height < 1) {
    throw new Error('PSDのキャンバスサイズを読み取れませんでした');
  }
  if (psd.width > PSD_MAX_DIMENSION || psd.height > PSD_MAX_DIMENSION) {
    throw new Error(`キャンバスが大きすぎます（最大 ${PSD_MAX_DIMENSION}px）`);
  }

  const warnings: string[] = [];
  const layers: PsdPlanLayer[] = [];

  const visit = (
    node: PsdNode,
    index: number,
    context: { groupKey: string | null; namePrefix: string; hidden: boolean; opacity: number },
  ) => {
    const label = context.namePrefix + nodeLabel(node, `レイヤー ${index + 1}`);

    if (node.children) {
      // グループ。ネストは最上位グループへ畳み込み、名前に階層を残す
      const groupKey = context.groupKey ?? `group-${layers.length}-${index}`;
      if (context.groupKey) warnings.push(`「${label}」: ネストしたグループを親グループに統合しました`);
      const groupOpacity = node.opacity ?? 1;
      if (groupOpacity < 1) warnings.push(`「${label}」: グループの不透明度を各レイヤーに乗算しました（合成結果が変わる場合があります）`);
      node.children.forEach((child, childIndex) => visit(child, childIndex, {
        groupKey,
        namePrefix: `${label}/`,
        hidden: context.hidden || node.hidden === true,
        opacity: context.opacity * groupOpacity,
      }));
      return;
    }

    if (node.adjustment !== undefined) {
      warnings.push(`「${label}」: 調整レイヤーは未対応のためスキップしました`);
      return;
    }

    const pixels = node.imageData;
    const width = (node.right ?? 0) - (node.left ?? 0);
    const height = (node.bottom ?? 0) - (node.top ?? 0);
    const hasPixels = !!pixels && pixels.width >= 1 && pixels.height >= 1 && width >= 1 && height >= 1;

    const blendSource = node.blendMode ?? 'normal';
    const blendMode = BLEND_MAP[blendSource];
    if (blendMode === undefined && blendSource !== 'normal') {
      warnings.push(`「${label}」: ブレンドモード「${blendSource}」は未対応のため通常にしました`);
    }
    const base: PsdPlanBase = {
      name: label,
      x: node.left ?? 0,
      y: node.top ?? 0,
      width: hasPixels ? pixels!.width : Math.max(1, width),
      height: hasPixels ? pixels!.height : Math.max(1, height),
      opacity: clampNumber((node.opacity ?? 1) * (node.fillOpacity ?? 1) * context.opacity, 0, 1),
      visible: !(node.hidden === true || context.hidden),
      clipToBelow: node.clipping === true,
      blendMode: blendMode ?? 'normal',
      groupKey: context.groupKey,
    };
    if (node.mask !== undefined) warnings.push(`「${label}」: レイヤーマスクは未反映です`);

    // Phase 2: テキストのネイティブ変換（失敗したらラスタライズへフォールバック）
    if (node.text !== undefined) {
      const planned = planText(node, label, warnings);
      if ('fallback' in planned) {
        warnings.push(`「${label}」: ${planned.fallback}のため画像として取り込みました`);
      } else {
        // 置換フォントは字幅が広がりがちで、PSDの実寸ボックスだと折り返してしまう。
        // 揃え位置を保ったまま幅に2割の余裕を持たせる。
        const extra = Math.round(base.width * 0.2);
        const x = planned.textAlign === 'center' ? base.x - extra / 2 : planned.textAlign === 'right' ? base.x - extra : base.x;
        layers.push({ ...base, x, width: base.width + extra, kind: 'text', ...planned });
        return;
      }
    } else if (node.vectorOrigination !== undefined || node.vectorFill !== undefined) {
      // Phase 2: 基本シェイプのネイティブ変換
      const planned = planShape(node, label, warnings);
      if ('fallback' in planned) {
        warnings.push(`「${label}」: ${planned.fallback}のため画像として取り込みました`);
      } else {
        const { bbox, ...details } = planned;
        layers.push({ ...base, ...(bbox ?? {}), ...details });
        return;
      }
    } else if (node.placedLayer !== undefined && hasPixels) {
      warnings.push(`「${label}」: スマートオブジェクトを画像として取り込みました`);
    }

    if (!hasPixels) {
      warnings.push(`「${label}」: 空のレイヤーのためスキップしました`);
      return;
    }
    if (node.effects !== undefined) warnUnsupportedEffects(node.effects, label, warnings, []);

    layers.push({ ...base, kind: 'image', pixels: pixels! });
  };

  (psd.children ?? []).forEach((node, index) => visit(node, index, { groupKey: null, namePrefix: '', hidden: false, opacity: 1 }));

  if (layers.length === 0) {
    if (!psd.imageData) throw new Error('取り込めるレイヤーが見つかりませんでした');
    warnings.push('レイヤー情報がないため、統合画像1枚として取り込みました');
    layers.push({
      kind: 'image',
      name: '統合画像',
      x: 0,
      y: 0,
      width: psd.imageData.width,
      height: psd.imageData.height,
      opacity: 1,
      visible: true,
      clipToBelow: false,
      blendMode: 'normal',
      groupKey: null,
      pixels: psd.imageData,
    });
  }

  // メンバーが1つだけのグループは Layer Studio の不変条件（2つ以上）を満たさないため解除
  const groupCounts = new Map<string, number>();
  for (const layer of layers) {
    if (layer.groupKey) groupCounts.set(layer.groupKey, (groupCounts.get(layer.groupKey) ?? 0) + 1);
  }
  for (const layer of layers) {
    if (layer.groupKey && (groupCounts.get(layer.groupKey) ?? 0) < 2) layer.groupKey = null;
  }

  // 最下層のクリッピングは基底が無いので外す
  if (layers[0]?.clipToBelow) {
    layers[0].clipToBelow = false;
    warnings.push(`「${layers[0].name}」: クリップ先が無いためクリッピングを解除しました`);
  }

  return {
    canvas: { width: Math.round(psd.width), height: Math.round(psd.height) },
    layers,
    reference: psd.imageData ?? null,
    warnings,
  };
}
