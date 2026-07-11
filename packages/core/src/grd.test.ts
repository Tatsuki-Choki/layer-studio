import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GrdParseError, parseGrd } from './grd.js';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'grd-fixtures');

function loadFixture(name: string): Uint8Array {
  const buffer = readFileSync(join(FIXTURES_DIR, name));
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

describe('parseGrd (v5系: descriptorベース)', () => {
  const result = parseGrd(loadFixture('v5-basic.grd'));

  it('日本語名のグラデーションを含む全ての解決可能なグラデーションを取り込む', () => {
    const names = result.gradients.map((g) => g.name);
    expect(names).toContain('虹色');
    expect(names).toContain('混色');
    expect(names).toContain('描画背景色');
    expect(names).toContain('HSB百分率');
    // ノイズとブックカラーはスキップされる
    expect(names).not.toContain('ノイズ');
    expect(names).not.toContain('ブック');
  });

  it('ノイズグラデーションをスキップして警告する', () => {
    expect(result.warnings.some((w) => w.includes('ノイズ') && w.includes('スキップ'))).toBe(true);
  });

  it('ブックカラーを含むグラデーションをスキップして警告する', () => {
    expect(result.warnings.some((w) => w.includes('ブックカラー'))).toBe(true);
  });

  it('RGB/HSBストップを正しいoffsetのsRGB hexへ変換し、両端の色を保持する', () => {
    const rainbow = result.gradients.find((g) => g.name === '虹色')!;
    expect(rainbow.stops[0]).toMatchObject({ offset: 0, color: '#ff0000' });
    expect(rainbow.stops.at(-1)).toMatchObject({ offset: 1, color: '#0000ff' });
  });

  it('50%から±5%超ずれるmidpointに補助ストップを1点挿入する', () => {
    const rainbow = result.gradients.find((g) => g.name === '虹色')!;
    // 元は3ストップ(0, 0.5, 1)だが、区間[0,0.5]のmidpoint=70(50から20ずれる)により補助ストップが挿入される
    const offsets = rainbow.stops.map((s) => s.offset);
    expect(offsets.length).toBeGreaterThan(3);
    // 挿入位置は 0 + 0.70*(0.5-0) = 0.35 付近
    expect(offsets.some((o) => Math.abs(o - 0.35) < 1e-6)).toBe(true);
  });

  it('独立した不透明度ストップをカラーストップ列にマージする（offsetの和集合）', () => {
    const rainbow = result.gradients.find((g) => g.name === '虹色')!;
    const at25 = rainbow.stops.find((s) => Math.abs(s.offset - 0.25) < 1e-6);
    expect(at25).toBeDefined();
    expect(at25!.opacity).toBeCloseTo(0.5, 2);
  });

  it('HSBのH値が#Prc(百分率)で符号化されていても#Angと同じ色になる', () => {
    const percentHue = result.gradients.find((g) => g.name === 'HSB百分率')!;
    // H=180(#Ang)相当をH=50(#Prc, 180/360*100)で符号化 -> シアンになるはず
    const last = percentHue.stops.at(-1)!;
    expect(last.color).toBe('#00ffff');
  });

  it('LAB/CMYK/グレースケールをsRGB hexへ変換する（近似許容）', () => {
    const mixed = result.gradients.find((g) => g.name === '混色')!;
    for (const stop of mixed.stops) {
      expect(stop.color).toMatch(/^#[0-9a-f]{6}$/);
    }
    // Lab(53.24, 80.09, 67.2) は赤に近い色になる
    expect(mixed.stops[0]!.color).toBe('#ff0000');
  });

  it('グレースケールは0=白,100=黒（インク濃度）として変換する', () => {
    const mixed = result.gradients.find((g) => g.name === '混色')!;
    // Gry=75（黒寄り）は白成分25%相当なのでかなり暗いグレーになる
    const grayStop = mixed.stops.at(-1)!;
    const r = parseInt(grayStop.color.slice(1, 3), 16);
    expect(r).toBeLessThan(90);
    expect(r).toBeGreaterThan(50);
  });

  it('描画色/背景色参照ストップを黒/白に固定して警告する', () => {
    const fgBg = result.gradients.find((g) => g.name === '描画背景色')!;
    expect(fgBg.stops[0]!.color).toBe('#000000');
    expect(fgBg.stops.at(-1)!.color).toBe('#ffffff');
    expect(result.warnings.some((w) => w.includes('描画色参照'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('背景色参照'))).toBe(true);
  });

  it('全ストップのoffsetが0..1に収まり昇順である', () => {
    for (const gradient of result.gradients) {
      let prev = -1;
      for (const stop of gradient.stops) {
        expect(stop.offset).toBeGreaterThanOrEqual(0);
        expect(stop.offset).toBeLessThanOrEqual(1);
        expect(stop.offset).toBeGreaterThanOrEqual(prev);
        prev = stop.offset;
      }
    }
  });
});

describe('parseGrd (v5系: Intrによる位置スケーリング)', () => {
  it('Lctnは既定の4096ではなくIntr（サンプル数）で割った位置になる', () => {
    const result = parseGrd(loadFixture('v5-custom-intr.grd'));
    const gradient = result.gradients.find((g) => g.name === 'カスタムIntr')!;
    // Intr=2048, Lctn=1024 なので offset = 1024/2048 = 0.5
    expect(gradient.stops.some((s) => Math.abs(s.offset - 0.5) < 1e-6)).toBe(true);
  });
});

describe('parseGrd (v5系: 汎用エンコーダを経由しない手組みバイナリ)', () => {
  it('writeDescriptor等の共通コードを使わず直接組み立てたv5ファイルも解釈できる', () => {
    const result = parseGrd(loadFixture('v5-handbuilt.grd'));
    expect(result.gradients).toHaveLength(1);
    const gradient = result.gradients[0]!;
    expect(gradient.name).toBe('HandBuilt');
    expect(gradient.stops[0]).toMatchObject({ offset: 0, color: '#ff0000' });
    expect(gradient.stops.at(-1)).toMatchObject({ offset: 1, color: '#00ff00' });
  });
});

describe('parseGrd (v3系: レガシー)', () => {
  it('signature "8BGR" + version(int16)=3 のコンテナを読み取れる', () => {
    const result = parseGrd(loadFixture('v3-legacy.grd'));
    expect(result.gradients.length).toBeGreaterThan(0);
  });

  it('RGB/HSB/Labが混在するカラーストップを変換する', () => {
    const result = parseGrd(loadFixture('v3-legacy.grd'));
    const legacy = result.gradients.find((g) => g.name === 'Legacy')!;
    expect(legacy.stops[0]).toMatchObject({ offset: 0, color: '#000000' }); // RGB(0,0,0)
    // HSB(0,100,100) -> 赤
    expect(legacy.stops.some((s) => s.color === '#ff0000')).toBe(true);
    expect(legacy.stops.at(-1)).toMatchObject({ offset: 1, color: '#ffffff' }); // Lab(100,0,0) -> 白
  });

  it('不透明度ストップ(0..255スケール)を0..1へ変換する', () => {
    const result = parseGrd(loadFixture('v3-legacy.grd'));
    const legacy = result.gradients.find((g) => g.name === 'Legacy')!;
    const halfOpaque = legacy.stops.find((s) => s.opacity !== undefined && Math.abs(s.opacity - 128 / 255) < 0.02);
    expect(halfOpaque).toBeDefined();
  });

  it('描画色/背景色参照ストップを黒/白に固定して警告する', () => {
    const result = parseGrd(loadFixture('v3-legacy.grd'));
    const fgBg = result.gradients.find((g) => g.name === 'ForeBack')!;
    expect(fgBg.stops[0]!.color).toBe('#000000');
    expect(fgBg.stops.at(-1)!.color).toBe('#ffffff');
    expect(result.warnings.some((w) => w.includes('描画色参照'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('背景色参照'))).toBe(true);
  });
});

describe('色変換の参照値', () => {
  it('LAB(100,0,0) は白、LAB(53.23,80.11,67.22) は赤に近い（/100二重適用バグの再発防止）', () => {
    const result = parseGrd(loadFixture('v5-basic.grd'));
    const mixed = result.gradients.find((g) => g.name === '混色')!;
    expect(mixed.stops[0]!.color).toBe('#ff0000');
  });
});

describe('parseGrd: 異常系（壊れた/未対応入力でクラッシュしないこと）', () => {
  it('短すぎる入力は型付きエラーを投げる', () => {
    expect(() => parseGrd(new Uint8Array([1, 2, 3]))).toThrow(GrdParseError);
  });

  it('"8BGR"シグネチャの無いゴミバイト列は型付きエラーを投げる', () => {
    expect(() => parseGrd(loadFixture('garbage.grd'))).toThrow(GrdParseError);
  });

  it('v5構造の途中で切れたファイルは型付きエラーを投げ、ネイティブ例外や無限ループを起こさない', () => {
    expect(() => parseGrd(loadFixture('v5-truncated.grd'))).toThrow(GrdParseError);
  });

  it('v3構造の途中で切れたファイルは型付きエラーを投げる', () => {
    expect(() => parseGrd(loadFixture('v3-truncated.grd'))).toThrow(GrdParseError);
  });

  it('巨大な文字列長を主張するフィールドがあっても無制限メモリ確保をせず、型付きエラーで即座に失敗する', () => {
    const start = Date.now();
    expect(() => parseGrd(loadFixture('v5-huge-length.grd'))).toThrow(GrdParseError);
    // 巨大確保・巨大ループを試みていれば数百ms～数秒以上かかるはずだが、境界チェックで即失敗するので高速に終わる
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('未対応バージョンは型付きエラーを投げる', () => {
    const buffer = new Uint8Array(8);
    const view = new DataView(buffer.buffer);
    buffer.set([0x38, 0x42, 0x47, 0x52], 0); // "8BGR"
    view.setUint16(4, 99); // 未対応バージョン
    expect(() => parseGrd(buffer)).toThrow(GrdParseError);
  });

  it('"8BGR"シグネチャが無い場合は即座に型付きエラーを投げる（旧実装はv3をシグネチャ無しと誤って許容していた）', () => {
    const buffer = new Uint8Array([0, 0, 0, 0, 0, 3, 0, 0]);
    expect(() => parseGrd(buffer)).toThrow(GrdParseError);
  });
});
