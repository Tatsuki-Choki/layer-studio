import type { ImageCrop } from './types.js';

export type SourceCropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * 画像をフレームいっぱいに敷く cover クロップを、元画像ピクセル座標で返す。
 * focalX / focalY は余白内の位置（0=左/上、1=右/下）、zoom は cover 状態からの倍率。
 * Fabric と SVG 書き出しの唯一の計算元として使う。
 */
export function imageCoverCrop(
  sourceWidth: number,
  sourceHeight: number,
  frameWidth: number,
  frameHeight: number,
  crop: ImageCrop,
): SourceCropRect {
  const safeSourceWidth = Math.max(1, sourceWidth);
  const safeSourceHeight = Math.max(1, sourceHeight);
  const safeFrameWidth = Math.max(1, frameWidth);
  const safeFrameHeight = Math.max(1, frameHeight);
  const frameRatio = safeFrameWidth / safeFrameHeight;
  const sourceRatio = safeSourceWidth / safeSourceHeight;
  const zoom = Math.max(1, crop.zoom);

  let width: number;
  let height: number;
  if (sourceRatio > frameRatio) {
    height = safeSourceHeight / zoom;
    width = height * frameRatio;
  } else {
    width = safeSourceWidth / zoom;
    height = width / frameRatio;
  }

  width = Math.min(safeSourceWidth, Math.max(1e-6, width));
  height = Math.min(safeSourceHeight, Math.max(1e-6, height));
  const availableX = Math.max(0, safeSourceWidth - width);
  const availableY = Math.max(0, safeSourceHeight - height);
  return {
    x: availableX * Math.min(1, Math.max(0, crop.focalX)),
    y: availableY * Math.min(1, Math.max(0, crop.focalY)),
    width,
    height,
  };
}
