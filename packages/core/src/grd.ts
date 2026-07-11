/**
 * Adobe Photoshop .grd（グラデーションプリセット）パーサ（docs/requirements/grd-import.md）。
 *
 * 対応フォーマット:
 *  - バージョン5系: "8BGR" シグネチャ＋Photoshop descriptor構造（CS以降の主流形式）
 *  - バージョン3系: シグネチャなしの軽量バイナリ（Photoshop 5以前の旧形式）
 *
 * descriptor構造のフィールド名（'Nm  ' / GrdF / Clrs / Trns / Clr など）は、ag-psd の
 * `DesciptorGradient` 型定義（PSD内グラデーション塗りレイヤーが同じdescriptorを使うため
 * 実データで検証済み）を仕様の裏付けとして参照した。ただしコアパッケージは依存ゼロ方針
 * のため、実装は本ファイル内で完結する自前のdescriptorリーダーとして書き起こしている。
 * v5のコンテナ側の外枠キー名（トップレベルdescriptor内でグラデーション一覧を保持する
 * キー）はコミュニティ解析でも確度が低いため、トップレベルdescriptor直下から最初に
 * 見つかった VlLs（リスト）をグラデーション列とみなすことで、キー名の揺れに対して
 * 頑健になるようにしている。
 *
 * v3系のバイナリレイアウトは公開仕様が存在しないため、コミュニティ解析情報をもとにした
 * 最善推定である（自作フィクスチャでのラウンドトリップのみ検証済み。実際のPhotoshop
 * 5以前が書き出したファイルでの検証はできていない）。
 *
 * 純関数のみで構成し、Node の fs/network には依存しない。すべての長さ・オフセット系
 * フィールドは読み取り前に境界チェックし、壊れた入力に対しては例外を投げるが
 * クラッシュや無制限メモリ確保はしない。
 */

export type ParsedGradientStop = {
  /** 0..1 の位置 */
  offset: number;
  /** '#rrggbb' 形式 */
  color: string;
  /** 省略時 1 */
  opacity?: number;
};

export type ParsedGradient = {
  name: string;
  stops: ParsedGradientStop[];
};

export type ParseGrdResult = {
  gradients: ParsedGradient[];
  warnings: string[];
};

/** 壊れた/未対応の .grd 入力を表す型付きエラー。呼び出し側で400等にマッピングする。 */
export class GrdParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GrdParseError';
  }
}

/** 1グラデーションあたりの取り込み中止（スキップ）を表す内部マーカー */
class SkipGradientError extends Error {}

const MAX_GRADIENTS = 500;
const MAX_STOPS = 32;
const MAX_DESCRIPTOR_ITEMS = 10_000;
const MAX_LIST_ITEMS = 100_000;
const MAX_STRING_UNITS = 1_000_000;
const MAX_DESCRIPTOR_DEPTH = 64;
const MAX_LEGACY_STOPS = 10_000;

// ---------------------------------------------------------------------------
// 低レベルリーダー: すべて境界チェック付き。範囲外読み取りは即座に GrdParseError。
// ---------------------------------------------------------------------------

class ByteReader {
  private readonly view: DataView;
  offset = 0;

  constructor(buffer: Uint8Array) {
    this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  get length(): number {
    return this.view.byteLength;
  }

  get remaining(): number {
    return this.view.byteLength - this.offset;
  }

  private need(n: number): void {
    if (!Number.isFinite(n) || n < 0 || this.offset + n > this.view.byteLength) {
      throw new GrdParseError('データの末尾を超えて読み取ろうとしました（壊れたファイルの可能性があります）');
    }
  }

  u8(): number {
    this.need(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.offset);
    this.offset += 2;
    return v;
  }

  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.offset);
    this.offset += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset);
    this.offset += 4;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset);
    this.offset += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.offset);
    this.offset += 8;
    return v;
  }

  bytes(n: number): Uint8Array {
    this.need(n);
    const v = new Uint8Array(this.view.buffer, this.view.byteOffset + this.offset, n);
    this.offset += n;
    return v;
  }

  ascii(n: number): string {
    const b = this.bytes(n);
    let s = '';
    for (const c of b) s += String.fromCharCode(c);
    return s;
  }

  /** units = UTF-16 コード単位数（バイト数ではない） */
  utf16be(units: number): string {
    if (units > MAX_STRING_UNITS) throw new GrdParseError('文字列長が上限を超えています');
    this.need(units * 2);
    let s = '';
    for (let i = 0; i < units; i += 1) {
      s += String.fromCharCode(this.view.getUint16(this.offset));
      this.offset += 2;
    }
    return s;
  }
}

function trimNulls(s: string): string {
  return s.replace(/\0+$/, '').trim();
}

// ---------------------------------------------------------------------------
// Photoshop descriptor 構造（v5系）
// ---------------------------------------------------------------------------

type DescValue =
  | { kind: 'Objc'; classId: string; items: Map<string, DescValue> }
  | { kind: 'VlLs'; items: DescValue[] }
  | { kind: 'doub'; value: number }
  | { kind: 'UntF'; unit: string; value: number }
  | { kind: 'TEXT'; value: string }
  | { kind: 'enum'; value: string }
  | { kind: 'long'; value: number }
  | { kind: 'bool'; value: boolean };

type Descriptor = { classId: string; items: Map<string, DescValue> };

/** classID/key共通の可変長ID文字列。長さ0は直後4バイトのリテラルコードを意味する。 */
function readIdString(r: ByteReader): string {
  const len = r.u32();
  if (len === 0) return r.ascii(4);
  if (len > MAX_STRING_UNITS) throw new GrdParseError('識別子の長さが上限を超えています');
  return r.ascii(len);
}

function readUnicodeString(r: ByteReader): string {
  const units = r.u32();
  return trimNulls(r.utf16be(units));
}

function readDescriptor(r: ByteReader, depth: number): Descriptor {
  if (depth > MAX_DESCRIPTOR_DEPTH) throw new GrdParseError('descriptorのネストが深すぎます');
  readUnicodeString(r); // name（未使用）
  const classId = readIdString(r);
  const count = r.u32();
  if (count > MAX_DESCRIPTOR_ITEMS) throw new GrdParseError('descriptorの項目数が上限を超えています');
  const items = new Map<string, DescValue>();
  for (let i = 0; i < count; i += 1) {
    const key = readIdString(r);
    items.set(key, readTypedValue(r, depth + 1));
  }
  return { classId, items };
}

function readTypedValue(r: ByteReader, depth: number): DescValue {
  if (depth > MAX_DESCRIPTOR_DEPTH) throw new GrdParseError('descriptorのネストが深すぎます');
  const type = r.ascii(4);
  switch (type) {
    case 'Objc':
    case 'GlbO': {
      const d = readDescriptor(r, depth + 1);
      return { kind: 'Objc', classId: d.classId, items: d.items };
    }
    case 'VlLs': {
      const count = r.u32();
      if (count > MAX_LIST_ITEMS) throw new GrdParseError('リストの項目数が上限を超えています');
      const items: DescValue[] = [];
      for (let i = 0; i < count; i += 1) items.push(readTypedValue(r, depth + 1));
      return { kind: 'VlLs', items };
    }
    case 'doub':
      return { kind: 'doub', value: r.f64() };
    case 'UntF': {
      const unit = r.ascii(4);
      const value = r.f64();
      return { kind: 'UntF', unit, value };
    }
    case 'TEXT':
      return { kind: 'TEXT', value: readUnicodeString(r) };
    case 'enum': {
      const typeId = readIdString(r);
      const value = readIdString(r);
      return { kind: 'enum', value: `${typeId}.${value}` };
    }
    case 'long':
      return { kind: 'long', value: r.i32() };
    case 'bool':
      return { kind: 'bool', value: r.u8() !== 0 };
    default:
      throw new GrdParseError(`未対応のdescriptor型です: ${JSON.stringify(type)}`);
  }
}

/** グラデーション一覧のキー名。selapa.netの解析およびag-psdのdescriptor型定義で確認済み。 */
const GRADIENT_LIST_KEY = 'GrdL';

function findGradientList(items: Map<string, DescValue>): DescValue[] | undefined {
  const preferred = items.get(GRADIENT_LIST_KEY);
  if (preferred && preferred.kind === 'VlLs') return preferred.items;
  // キー名が想定と異なる実ファイルにも頑健であるよう、フォールバックとして
  // トップレベル直下から最初に見つかったVlLsを採用する。
  for (const value of items.values()) {
    if (value.kind === 'VlLs') return value.items;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 色変換: RGB / HSB / LAB / CMYK / グレースケール → sRGB hex
// ---------------------------------------------------------------------------

type Rgb = { r: number; g: number; b: number };

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function hex2(v: number): string {
  return clamp255(v).toString(16).padStart(2, '0');
}

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

function hsbToRgb(h: number, s: number, b: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const bri = Math.max(0, Math.min(100, b)) / 100;
  const c = bri * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = bri - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
}

function cmykToRgb(c: number, m: number, y: number, k: number): Rgb {
  const cc = Math.max(0, Math.min(100, c)) / 100;
  const mm = Math.max(0, Math.min(100, m)) / 100;
  const yy = Math.max(0, Math.min(100, y)) / 100;
  const kk = Math.max(0, Math.min(100, k)) / 100;
  return {
    r: 255 * (1 - cc) * (1 - kk),
    g: 255 * (1 - mm) * (1 - kk),
    b: 255 * (1 - yy) * (1 - kk),
  };
}

/**
 * Photoshopの 'Gry ' はインク濃度（0=白, 100=黒）。ag-psdのColor型がグレースケールを
 * CMYKのK成分と同じ意味の `k` フィールドとして表現している（descriptor.js中
 * `{ k: color['Gry '] }`）ことからもこの極性が裏付けられる。
 */
function grayToRgb(gray: number): Rgb {
  const v = ((100 - Math.max(0, Math.min(100, gray))) / 100) * 255;
  return { r: v, g: v, b: v };
}

/** L*a*b* (D65) → sRGB。色ズレは許容（要件どおり近似変換）。 */
function labToRgb(L: number, a: number, b: number): Rgb {
  const y = (L + 16) / 116;
  const x = a / 500 + y;
  const z = y - b / 200;
  const f = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const X = f(x) * 95.047;
  const Y = f(y) * 100.0;
  const Z = f(z) * 108.883;
  // 変換行列の係数は既に「XYZ(0..100基準) → sRGB線形値(0..1)」に正規化済みのため、
  // ここで追加の /100 をしてはいけない（していたのが旧実装のバグ。例: LAB(100,0,0)は
  // この式のままで r=g=b≈1.0 となり白になる）。
  let r = X * 0.032406 + Y * -0.015372 + Z * -0.004986;
  let g = X * -0.009689 + Y * 0.018758 + Z * 0.000415;
  let bb = X * 0.000557 + Y * -0.00204 + Z * 0.01057;
  const gamma = (v: number) => (v > 0.0031308 ? 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055 : 12.92 * v);
  r = gamma(r);
  g = gamma(g);
  bb = gamma(bb);
  return { r: r * 255, g: g * 255, b: bb * 255 };
}

function getDoub(items: Map<string, DescValue>, key: string): number {
  const v = items.get(key);
  if (!v || v.kind !== 'doub') throw new GrdParseError(`descriptorのフィールド ${key} が数値ではありません`);
  return v.value;
}

function getUntF(items: Map<string, DescValue>, key: string): number {
  const v = items.get(key);
  if (!v || v.kind !== 'UntF') throw new GrdParseError(`descriptorのフィールド ${key} が単位付き数値ではありません`);
  return v.value;
}

/**
 * HSBCの 'H   ' は '#Ang'（度, 0..360）または '#Prc'（百分率, 0..100）のどちらでも
 * 書き出され得る（ag-psd descriptor.js の parsePercentOrAngle が両方を許容している）。
 * ここでは常に度数(0..360)へ正規化して返す。
 */
function getAngleDegrees(items: Map<string, DescValue>, key: string): number {
  const v = items.get(key);
  if (!v || v.kind !== 'UntF') throw new GrdParseError(`descriptorのフィールド ${key} が単位付き数値ではありません`);
  if (v.unit === '#Prc') return (v.value / 100) * 360;
  return v.value;
}

/** 色descriptorを sRGB hex に変換。ブックカラー（RGB/HSB/LAB/CMYK/グレースケール以外）は null。 */
function convertColorDescriptor(color: DescValue): string | null {
  if (color.kind !== 'Objc') return null;
  const { classId, items } = color;
  switch (classId) {
    case 'RGBC': {
      if (items.has('Rd  ')) {
        return rgbToHex({ r: getDoub(items, 'Rd  '), g: getDoub(items, 'Grn '), b: getDoub(items, 'Bl  ') });
      }
      if (items.has('redFloat')) {
        return rgbToHex({
          r: getDoub(items, 'redFloat') * 255,
          g: getDoub(items, 'greenFloat') * 255,
          b: getDoub(items, 'blueFloat') * 255,
        });
      }
      return null;
    }
    case 'HSBC':
      return rgbToHex(hsbToRgb(getAngleDegrees(items, 'H   '), getDoub(items, 'Strt'), getDoub(items, 'Brgh')));
    case 'CMYC':
      return rgbToHex(
        cmykToRgb(getDoub(items, 'Cyn '), getDoub(items, 'Mgnt'), getDoub(items, 'Ylw '), getDoub(items, 'Blck')),
      );
    case 'GRYC':
      return rgbToHex(grayToRgb(getDoub(items, 'Gry ')));
    case 'LABC':
      return rgbToHex(labToRgb(getDoub(items, 'Lmnc'), getDoub(items, 'A   '), getDoub(items, 'B   ')));
    default:
      // PANTONE等のブックカラーはRGB値を持たない
      return null;
  }
}

// ---------------------------------------------------------------------------
// ストップ列の組み立て（カラーストップ／不透明度ストップのマージ・midpoint近似・間引き）
// ---------------------------------------------------------------------------

type RawColorStop = { offset: number; midpoint: number; hex: string };
type RawOpacityStop = { offset: number; opacity: number };

function hexToRgb(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function mixHex(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * t,
    g: ca.g + (cb.g - ca.g) * t,
    b: ca.b + (cb.b - ca.b) * t,
  });
}

function colorDistance(a: string, b: string): number {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return Math.sqrt((ca.r - cb.r) ** 2 + (ca.g - cb.g) ** 2 + (ca.b - cb.b) ** 2);
}

/** 隣接ストップ間の50%から±5%超ずれるmidpointを、実際にその色が現れる位置へ補助ストップとして挿入する */
function expandMidpoints(stops: RawColorStop[]): RawColorStop[] {
  if (stops.length < 2) return stops;
  // Photoshopのmidpointは「次ストップ側」の descriptor に格納される規約（Clrs配列の各要素が
  // 自身と前ストップの間の区間のmidpointを持つ）に倣い、区間ごとに補助ストップを挿入する。
  const result: RawColorStop[] = [stops[0]!];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    const mid = b.midpoint;
    if (Math.abs(mid - 50) > 5 && mid > 0 && mid < 100 && b.offset > a.offset) {
      const auxOffset = a.offset + (mid / 100) * (b.offset - a.offset);
      const auxColor = mixHex(a.hex, b.hex, 0.5);
      result.push({ offset: auxOffset, midpoint: 50, hex: auxColor });
    }
    result.push(b);
  }
  return result;
}

function interpolateColorAt(stops: RawColorStop[], offset: number): string {
  if (stops.length === 0) return '#000000';
  if (offset <= stops[0]!.offset) return stops[0]!.hex;
  const last = stops[stops.length - 1]!;
  if (offset >= last.offset) return last.hex;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (offset >= a.offset && offset <= b.offset) {
      const t = b.offset === a.offset ? 0 : (offset - a.offset) / (b.offset - a.offset);
      return mixHex(a.hex, b.hex, t);
    }
  }
  return last.hex;
}

function interpolateOpacityAt(stops: RawOpacityStop[], offset: number): number {
  if (stops.length === 0) return 1;
  if (offset <= stops[0]!.offset) return stops[0]!.opacity;
  const last = stops[stops.length - 1]!;
  if (offset >= last.offset) return last.opacity;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (offset >= a.offset && offset <= b.offset) {
      const t = b.offset === a.offset ? 0 : (offset - a.offset) / (b.offset - a.offset);
      return a.opacity + (b.opacity - a.opacity) * t;
    }
  }
  return last.opacity;
}

function buildStops(colorStopsIn: RawColorStop[], opacityStopsIn: RawOpacityStop[], warnings: string[], label: string): ParsedGradientStop[] {
  const colorStops = expandMidpoints([...colorStopsIn].sort((a, b) => a.offset - b.offset));
  const opacityStops = [...opacityStopsIn].sort((a, b) => a.offset - b.offset);

  const offsets = new Set<number>();
  for (const s of colorStops) offsets.add(clampOffset(s.offset));
  for (const s of opacityStops) offsets.add(clampOffset(s.offset));
  const sortedOffsets = [...offsets].sort((a, b) => a - b);

  let stops: ParsedGradientStop[] = sortedOffsets.map((offset) => {
    const color = interpolateColorAt(colorStops, offset);
    const opacity = opacityStops.length > 0 ? interpolateOpacityAt(opacityStops, offset) : 1;
    const stop: ParsedGradientStop = { offset, color };
    if (opacity < 1) stop.opacity = Math.max(0, Math.min(1, opacity));
    return stop;
  });

  if (stops.length > MAX_STOPS) {
    const dropped = stops.length - MAX_STOPS;
    while (stops.length > MAX_STOPS) {
      let worstIndex = -1;
      let worstError = Infinity;
      for (let i = 1; i < stops.length - 1; i += 1) {
        const prev = stops[i - 1]!;
        const cur = stops[i]!;
        const next = stops[i + 1]!;
        const t = next.offset === prev.offset ? 0 : (cur.offset - prev.offset) / (next.offset - prev.offset);
        const predictedColor = mixHex(prev.color, next.color, t);
        const predictedOpacity = (prev.opacity ?? 1) + ((next.opacity ?? 1) - (prev.opacity ?? 1)) * t;
        // 色差(0..255スケール)と不透明度差(0..1を255スケールに揃えて合算)の両方を
        // 「間引いた場合の見た目の変化」として評価する（不透明度の変曲点も保持するため）。
        const error = colorDistance(cur.color, predictedColor) + Math.abs((cur.opacity ?? 1) - predictedOpacity) * 255;
        if (error < worstError) {
          worstError = error;
          worstIndex = i;
        }
      }
      if (worstIndex === -1) break;
      stops.splice(worstIndex, 1);
    }
    warnings.push(`「${label}」: ストップ数が上限(${MAX_STOPS})を超えたため ${dropped} 件を間引きました`);
  }

  return stops;
}

function clampOffset(v: number): number {
  return Math.max(0, Math.min(1, v));
}

// ---------------------------------------------------------------------------
// v5系（descriptorベース）
// ---------------------------------------------------------------------------

function convertGradientObjc(desc: Descriptor, warnings: string[]): ParsedGradient {
  const nameValue = desc.items.get('Nm  ');
  const name = nameValue && nameValue.kind === 'TEXT' && nameValue.value.length > 0 ? nameValue.value : 'グラデーション';

  const grdF = desc.items.get('GrdF');
  if (grdF && grdF.kind === 'enum' && grdF.value === 'GrdF.ClNs') {
    warnings.push(`「${name}」: ノイズグラデーションは未対応のためスキップしました`);
    throw new SkipGradientError();
  }

  const clrsValue = desc.items.get('Clrs');
  if (!clrsValue || clrsValue.kind !== 'VlLs') {
    warnings.push(`「${name}」: カラーストップが見つからないためスキップしました`);
    throw new SkipGradientError();
  }

  // Lctn（位置）は固定4096ではなく Intr（サンプル数、既定4096）を分母とする
  // （ag-psd descriptor.js の parseGradient: `location: s.Lctn / (grad.Intr || 4096)`）。
  const intrValue = desc.items.get('Intr');
  const samples = intrValue && intrValue.kind === 'long' && intrValue.value > 0 ? intrValue.value : 4096;

  const colorStops: RawColorStop[] = [];
  for (const entry of clrsValue.items) {
    if (entry.kind !== 'Objc') continue;
    const clr = entry.items.get('Clr ');
    if (!clr) continue;
    let hex = convertColorDescriptor(clr);
    const typeValue = entry.items.get('Type');
    const type = typeValue && typeValue.kind === 'enum' ? typeValue.value : 'Clry.UsrS';
    if (hex === null) {
      if (type === 'Clry.FrgC') {
        hex = '#000000';
        warnings.push(`「${name}」: 描画色参照のストップを黒に固定しました`);
      } else if (type === 'Clry.BckC') {
        hex = '#ffffff';
        warnings.push(`「${name}」: 背景色参照のストップを白に固定しました`);
      } else {
        warnings.push(`「${name}」: ブックカラー（名前参照のみの色）を含むためスキップしました`);
        throw new SkipGradientError();
      }
    } else if (type === 'Clry.FrgC') {
      hex = '#000000';
      warnings.push(`「${name}」: 描画色参照のストップを黒に固定しました`);
    } else if (type === 'Clry.BckC') {
      hex = '#ffffff';
      warnings.push(`「${name}」: 背景色参照のストップを白に固定しました`);
    }
    const location = entry.items.get('Lctn');
    const midpoint = entry.items.get('Mdpn');
    const loc = location && location.kind === 'long' ? location.value : 0;
    const mid = midpoint && midpoint.kind === 'long' ? midpoint.value : 50;
    colorStops.push({ offset: clampOffset(loc / samples), midpoint: mid, hex });
  }

  if (colorStops.length < 2) {
    warnings.push(`「${name}」: 有効なカラーストップが2件未満のためスキップしました`);
    throw new SkipGradientError();
  }

  const opacityStops: RawOpacityStop[] = [];
  const trnsValue = desc.items.get('Trns');
  if (trnsValue && trnsValue.kind === 'VlLs') {
    for (const entry of trnsValue.items) {
      if (entry.kind !== 'Objc') continue;
      const opct = entry.items.get('Opct');
      const location = entry.items.get('Lctn');
      const opacity = opct && opct.kind === 'UntF' ? opct.value / 100 : 1;
      const loc = location && location.kind === 'long' ? location.value : 0;
      opacityStops.push({ offset: clampOffset(loc / samples), opacity: Math.max(0, Math.min(1, opacity)) });
    }
  }

  return { name, stops: buildStops(colorStops, opacityStops, warnings, name) };
}

/**
 * v5コンテナ: "8BGR" シグネチャ（呼び出し側で読み取り済み）に続き、
 * バージョン(int16, =5) → descriptorバージョン印(4バイト, "00 00 00 10") → descriptor
 * という順（selapa.netの解析: "If version is 5 ... it's followed by 4 bytes
 * '00 00 00 10' ... and a descriptor"）。
 */
function parseV5(r: ByteReader, warnings: string[]): ParsedGradient[] {
  const descriptorVersion = r.u32();
  if (descriptorVersion !== 16) {
    warnings.push(`未知のdescriptorバージョン(${descriptorVersion})です。可能な範囲で読み取ります`);
  }
  const root = readDescriptor(r, 0);
  const list = findGradientList(root.items);
  if (!list) throw new GrdParseError('グラデーション一覧を読み取れませんでした（descriptor構造が想定と異なります）');

  const gradients: ParsedGradient[] = [];
  let truncated = false;
  for (const entry of list) {
    if (entry.kind !== 'Objc') continue;
    if (gradients.length >= MAX_GRADIENTS) {
      truncated = true;
      break;
    }
    try {
      gradients.push(convertGradientObjc({ classId: entry.classId, items: entry.items }, warnings));
    } catch (error) {
      if (!(error instanceof SkipGradientError)) throw error;
    }
  }
  if (truncated) warnings.push(`グラデーション数が上限(${MAX_GRADIENTS})を超えたため以降を切り捨てました`);
  return gradients;
}

// ---------------------------------------------------------------------------
// v3系（レガシー）。"8BGR" シグネチャ＋int16バージョン(呼び出し側で読み取り済み)に続く。
// レイアウトは selapa.net の .grd フォーマット解析（実物ファイルの逆解析）に基づく:
//   Number of gradients: int16
//   各グラデーション:
//     Name: Pascal string（1バイト長 + ASCII）
//     Number of color stops: int16
//     カラーストップ ×N:
//       offset: int32 [0:4096] / midpoint: int32 (%) / colorModel: int16
//       color values: int16 ×4 / colorType: int16
//     Number of transparency stops: int16
//     透明度ストップ ×N:
//       offset: int32 [0:4096] / midpoint: int32 (%) / opacity: int16 [0:255]
//     予約領域: 6バイト（常に0）
// colorModel: 0=RGB, 1=HSB, 2=CMYK, 7=Lab, 8=Grayscale（上記以外はブックカラー）。
// 各colorModelでの4値の実数スケール（0..255 / 0..360 / 0..100 等）は一次資料に
// 明記が無いため、v5 descriptor側の素の数値表現（doubがそのまま0..100等の直値である
// こと）に倣い「格納値をそのまま直値として扱う」方針を採用した“最善推定”である。
// ここは実際のPhotoshop書き出しファイルで検証できていない。
// ---------------------------------------------------------------------------

const LEGACY_COLOR_MODEL = { RGB: 0, HSB: 1, CMYK: 2, LAB: 7, GRAYSCALE: 8 } as const;

function readLegacyName(r: ByteReader): string {
  const len = r.u8();
  return trimNulls(r.ascii(len));
}

/** v3の colorModel + 4値(int16) を sRGB hex に変換。ブックカラー（未知のcolorModel）は null。 */
function convertLegacyColor(colorModel: number, values: [number, number, number, number]): string | null {
  const [v0, v1, v2, v3] = values;
  switch (colorModel) {
    case LEGACY_COLOR_MODEL.RGB:
      return rgbToHex({ r: v0, g: v1, b: v2 });
    case LEGACY_COLOR_MODEL.HSB:
      return rgbToHex(hsbToRgb(v0, v1, v2));
    case LEGACY_COLOR_MODEL.CMYK:
      return rgbToHex(cmykToRgb(v0, v1, v2, v3));
    case LEGACY_COLOR_MODEL.LAB:
      return rgbToHex(labToRgb(v0, v1, v2));
    case LEGACY_COLOR_MODEL.GRAYSCALE:
      return rgbToHex(grayToRgb(v0));
    default:
      return null;
  }
}

function parseV3(r: ByteReader, version: number, warnings: string[]): ParsedGradient[] {
  const count = r.u16();

  const gradients: ParsedGradient[] = [];
  let truncated = false;
  for (let g = 0; g < count; g += 1) {
    if (gradients.length >= MAX_GRADIENTS) {
      truncated = true;
      break;
    }
    const name = readLegacyName(r) || `グラデーション ${g + 1}`;

    const colorStopCount = r.u16();
    if (colorStopCount > MAX_LEGACY_STOPS) throw new GrdParseError('カラーストップ数が上限を超えています');
    const colorStops: RawColorStop[] = [];
    let skipGradient = false;
    for (let i = 0; i < colorStopCount; i += 1) {
      const location = r.i32();
      const midpoint = r.i32();
      const colorModel = r.i16();
      const values: [number, number, number, number] = [r.i16(), r.i16(), r.i16(), r.i16()];
      const colorType = r.i16();

      let hex = convertLegacyColor(colorModel, values);
      if (hex === null) {
        warnings.push(`「${name}」: ブックカラー（名前参照のみの色）を含むためスキップしました`);
        skipGradient = true;
        continue;
      }
      if (colorType === 1) {
        hex = '#000000';
        warnings.push(`「${name}」: 描画色参照のストップを黒に固定しました`);
      } else if (colorType === 2) {
        hex = '#ffffff';
        warnings.push(`「${name}」: 背景色参照のストップを白に固定しました`);
      }
      colorStops.push({ offset: clampOffset(location / 4096), midpoint, hex });
    }

    const opacityStopCount = r.u16();
    if (opacityStopCount > MAX_LEGACY_STOPS) throw new GrdParseError('不透明度ストップ数が上限を超えています');
    const opacityStops: RawOpacityStop[] = [];
    for (let i = 0; i < opacityStopCount; i += 1) {
      const location = r.i32();
      r.i32(); // midpoint（不透明度側は近似で使用しない）
      const opacity = r.i16();
      opacityStops.push({ offset: clampOffset(location / 4096), opacity: Math.max(0, Math.min(1, opacity / 255)) });
    }

    r.bytes(6); // 予約領域（常に0）

    if (skipGradient || colorStops.length < 2) {
      if (!skipGradient) warnings.push(`「${name}」: 有効なカラーストップが2件未満のためスキップしました`);
      continue;
    }
    gradients.push({ name, stops: buildStops(colorStops, opacityStops, warnings, name) });
  }
  if (truncated) warnings.push(`グラデーション数が上限(${MAX_GRADIENTS})を超えたため以降を切り捨てました`);
  void version; // 現状はversion 3のみ確認済み。将来のバージョン差異のためにシグネチャを残す
  return gradients;
}

// ---------------------------------------------------------------------------
// エントリポイント
// ---------------------------------------------------------------------------

/**
 * ファイル先頭の共通レイアウト: "8BGR" シグネチャ（4バイト）＋ バージョン(int16)。
 * v3系・v5系いずれもこのシグネチャを持つ（selapa.netの解析で確認済み。旧実装は
 * v3にシグネチャが無いと誤って仮定していた）。シグネチャが無い入力は即座にエラーとする。
 */
export function parseGrd(buffer: Uint8Array): ParseGrdResult {
  if (buffer.length < 6) throw new GrdParseError('ファイルが小さすぎます（.grdとして読み取れません）');

  const warnings: string[] = [];
  const header = new ByteReader(buffer);
  const signature = header.ascii(4);
  if (signature !== '8BGR') {
    throw new GrdParseError('.grdファイルとして認識できませんでした（シグネチャ不一致）');
  }
  const version = header.u16();

  let gradients: ParsedGradient[];
  if (version === 5) {
    gradients = parseV5(header, warnings);
  } else if (version >= 1 && version <= 4) {
    gradients = parseV3(header, version, warnings);
  } else {
    throw new GrdParseError(`未対応の.grdバージョンです: ${version}`);
  }

  return { gradients, warnings };
}
