import type { ShapeKind } from './types.js';

export type Point = { x: number; y: number };

const REGULAR_SIDES: Partial<Record<ShapeKind, number>> = {
  triangle: 3,
  diamond: 4,
  pentagon: 5,
  hexagon: 6,
};

/** width×height の境界ボックスに内接する正多角形。上向き頂点から時計回り。 */
function regularPolygonPoints(sides: number, width: number, height: number): Point[] {
  const cx = width / 2;
  const cy = height / 2;
  const rx = width / 2;
  const ry = height / 2;
  const start = -Math.PI / 2;
  const points: Point[] = [];
  for (let i = 0; i < sides; i += 1) {
    const angle = start + (i * 2 * Math.PI) / sides;
    points.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
  }
  return points;
}

function starPoints(width: number, height: number, pointCount: number, innerRatio: number): Point[] {
  const cx = width / 2;
  const cy = height / 2;
  const rx = width / 2;
  const ry = height / 2;
  const start = -Math.PI / 2;
  const step = Math.PI / pointCount;
  const points: Point[] = [];
  for (let i = 0; i < pointCount * 2; i += 1) {
    const angle = start + i * step;
    const scale = i % 2 === 0 ? 1 : innerRatio;
    points.push({ x: cx + rx * scale * Math.cos(angle), y: cy + ry * scale * Math.sin(angle) });
  }
  return points;
}

/** 右向きの矢印。軸が高さの中央40%、矢じりが幅の右側35%。 */
function arrowPoints(width: number, height: number): Point[] {
  const shaftRatio = 0.4;
  const headRatio = 0.35;
  const shaftTop = (height * (1 - shaftRatio)) / 2;
  const shaftBottom = shaftTop + height * shaftRatio;
  const headStart = width * (1 - headRatio);
  return [
    { x: 0, y: shaftTop },
    { x: headStart, y: shaftTop },
    { x: headStart, y: 0 },
    { x: width, y: height / 2 },
    { x: headStart, y: height },
    { x: headStart, y: shaftBottom },
    { x: 0, y: shaftBottom },
  ];
}

/**
 * グラデーション角度（度）→ 単位正方形上の始点・終点座標。
 * レンダラー（SVG linearGradient）と fabric キャンバスの唯一のソース。
 */
export function gradientCoords(angle: number): { x1: number; y1: number; x2: number; y2: number } {
  const radians = (angle * Math.PI) / 180;
  const dx = Math.cos(radians) / 2;
  const dy = Math.sin(radians) / 2;
  return { x1: 0.5 - dx, y1: 0.5 - dy, x2: 0.5 + dx, y2: 0.5 + dy };
}

/** shape レイヤーの塗り輪郭を width×height のローカル座標で返す。レンダラーと fabric キャンバスの唯一のソース。 */
export function shapePoints(
  shape: ShapeKind,
  width: number,
  height: number,
  options: { pointCount?: number | undefined; innerRatio?: number | undefined } = {},
): Point[] {
  const w = Math.max(width, 0.01);
  const h = Math.max(height, 0.01);
  if (shape === 'star') {
    const pointCount = Math.round(Math.max(3, Math.min(24, options.pointCount ?? 5)));
    const innerRatio = Math.max(0.1, Math.min(0.9, options.innerRatio ?? 0.5));
    return starPoints(w, h, pointCount, innerRatio);
  }
  if (shape === 'arrow') return arrowPoints(w, h);
  return regularPolygonPoints(REGULAR_SIDES[shape] ?? 3, w, h);
}
