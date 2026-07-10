import type { ImageAdjustments } from './types.js';

/**
 * レタッチ値を 4x5 カラーマトリクス（行: R,G,B,A × 列: R,G,B,A,offset）に変換する。
 * キャンバス（fabric の ColorMatrix フィルタ）と書き出し（SVG feColorMatrix, sRGB 補間）の
 * 両方にこの同じ行列を渡すことで、編集画面と書き出し結果の見た目を一致させる。
 * オフセットは 0〜1 スケール（fabric / SVG とも同じ解釈）。
 */

const IDENTITY: readonly number[] = [
  1, 0, 0, 0, 0,
  0, 1, 0, 0, 0,
  0, 0, 1, 0, 0,
  0, 0, 0, 1, 0,
];

/** result = after ∘ before（before を先に適用してから after を適用する合成） */
function composeColorMatrix(after: readonly number[], before: readonly number[]): number[] {
  const result = new Array<number>(20).fill(0);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      let sum = col === 4 ? after[row * 5 + 4]! : 0;
      for (let inner = 0; inner < 4; inner += 1) {
        sum += after[row * 5 + inner]! * before[inner * 5 + col]!;
      }
      result[row * 5 + col] = sum;
    }
  }
  return result;
}

export function hasImageAdjustments(adjustments?: ImageAdjustments): boolean {
  if (!adjustments) return false;
  return [adjustments.brightness, adjustments.contrast, adjustments.saturation, adjustments.temperature]
    .some((value) => (value ?? 0) !== 0);
}

export function imageAdjustmentsMatrix(adjustments: ImageAdjustments): number[] {
  const temperature = (adjustments.temperature ?? 0) / 100;
  const saturation = 1 + (adjustments.saturation ?? 0) / 100;
  const contrast = 1 + (adjustments.contrast ?? 0) / 100;
  const brightness = ((adjustments.brightness ?? 0) / 100) * 0.5;

  let matrix = [...IDENTITY];

  // 1) 色温度: 暖色(+)は赤を持ち上げ青を下げる。寒色(-)はその逆
  matrix = composeColorMatrix([
    1 + 0.2 * temperature, 0, 0, 0, 0,
    0, 1, 0, 0, 0,
    0, 0, 1 - 0.2 * temperature, 0, 0,
    0, 0, 0, 1, 0,
  ], matrix);

  // 2) 彩度: SVG feColorMatrix type="saturate" と同じ輝度係数
  const lumR = 0.213;
  const lumG = 0.715;
  const lumB = 0.072;
  matrix = composeColorMatrix([
    lumR + (1 - lumR) * saturation, lumG * (1 - saturation), lumB * (1 - saturation), 0, 0,
    lumR * (1 - saturation), lumG + (1 - lumG) * saturation, lumB * (1 - saturation), 0, 0,
    lumR * (1 - saturation), lumG * (1 - saturation), lumB + (1 - lumB) * saturation, 0, 0,
    0, 0, 0, 1, 0,
  ], matrix);

  // 3) コントラスト: 中間グレー(0.5)を支点に傾きを変える
  const contrastOffset = 0.5 * (1 - contrast);
  matrix = composeColorMatrix([
    contrast, 0, 0, 0, contrastOffset,
    0, contrast, 0, 0, contrastOffset,
    0, 0, contrast, 0, contrastOffset,
    0, 0, 0, 1, 0,
  ], matrix);

  // 4) 明るさ: 一律オフセット（±0.5 = ±50% まで）
  matrix = composeColorMatrix([
    1, 0, 0, 0, brightness,
    0, 1, 0, 0, brightness,
    0, 0, 1, 0, brightness,
    0, 0, 0, 1, 0,
  ], matrix);

  return matrix;
}
