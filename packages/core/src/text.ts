import type { TextLayer } from './types.js';

/*
 * テキスト描画のうち「見た目を決める計算」の唯一のソース。
 * fabric キャンバス（apps/web）と SVG レンダラー（packages/renderer）の両方がここを使い、
 * 編集画面と書き出しのパリティを保つ。バックエンド固有の処理（ctx.shadowBlur への変換、
 * SVG フィルタの stdDeviation 換算など）だけを各実装に残す。
 */

export type VerticalGlyph = { char: string; x: number; y: number; size: number };

/**
 * 縦書きテキストのグリフ配置（レイヤーローカル座標、各グリフの中心点）。
 * 列＝'\n' 区切り（右→左）、字送り＝size + letterSpacing、通し index は改行も1文字と数える。
 */
export function verticalTextLayout(
  layer: Pick<TextLayer, 'text' | 'fontSize' | 'lineHeight' | 'letterSpacing' | 'verticalAlign' | 'kerning' | 'charSizes'>,
  width: number,
  height: number,
): VerticalGlyph[] {
  const columns = layer.text.split('\n');
  const columnAdvance = layer.fontSize * layer.lineHeight;
  const align = layer.verticalAlign ?? 'top';
  const kernAt = (globalIndex: number) => layer.kerning?.[String(globalIndex)] ?? 0;
  const result: VerticalGlyph[] = [];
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
      ? (height - contentHeight) / 2
      : align === 'bottom'
        ? height - contentHeight
        : 0;
    const centerX = width - columnAdvance * columnIndex - columnAdvance / 2;
    let cursorY = startY;
    glyphs.forEach((char, charIndex) => {
      cursorY += gaps[charIndex]!;
      result.push({ char, x: centerX, y: cursorY + advances[charIndex]! / 2, size: sizes[charIndex]! });
      cursorY += advances[charIndex]!;
    });
    globalBase += glyphs.length + 1;
  });
  return result;
}

export type TextStylePass =
  | { kind: 'shadow'; color: string; blur: number; offsetX: number; offsetY: number; opacity: number; silhouetteStrokeWidth: number }
  | { kind: 'glow'; color: string; blur: number; opacity: number; silhouetteStrokeWidth: number }
  | { kind: 'stroke'; color: string; width: number }
  | { kind: 'fill' };

/**
 * Photoshop 風レイヤースタイルの描画パス計画:
 * ドロップシャドウ → 光彩（外側） → 境界線（太い順） → 本体塗り。
 * シルエット（影・光彩の下地）は最太境界線の2倍幅、光彩はさらに max(2, blur/3) 太らせる。
 * 境界線は中心線描画のため保存値の2倍幅で描く（半分は塗りに隠れる）。
 */
export function textStylePasses(layer: Pick<TextLayer, 'strokes' | 'outerGlow' | 'dropShadow'>): TextStylePass[] {
  const strokes = (layer.strokes ?? []).filter((stroke) => stroke.width > 0).sort((a, b) => b.width - a.width);
  const widest = strokes[0]?.width ?? 0;
  const passes: TextStylePass[] = [];
  if (layer.dropShadow?.enabled) {
    const shadow = layer.dropShadow;
    passes.push({
      kind: 'shadow',
      color: shadow.color,
      blur: shadow.blur,
      offsetX: shadow.offsetX,
      offsetY: shadow.offsetY,
      opacity: shadow.opacity,
      silhouetteStrokeWidth: widest * 2,
    });
  }
  if (layer.outerGlow?.enabled) {
    const glow = layer.outerGlow;
    passes.push({
      kind: 'glow',
      color: glow.color,
      blur: Math.max(glow.blur, 0.5),
      opacity: glow.opacity,
      silhouetteStrokeWidth: widest * 2 + Math.max(2, glow.blur / 3),
    });
  }
  for (const stroke of strokes) passes.push({ kind: 'stroke', color: stroke.color, width: stroke.width * 2 });
  passes.push({ kind: 'fill' });
  return passes;
}
