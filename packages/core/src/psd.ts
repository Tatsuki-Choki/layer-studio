/**
 * PSDインポート Phase 1 のプランナー（docs/requirements/psd-import.md）。
 * ag-psd がパースした構造（の必要部分）を受け取り、全レイヤーを個別ラスタライズで
 * 取り込むための「プラン」を返す。PNGエンコードとアセット登録はサーバー側の仕事。
 *
 * ag-psd に依存しないよう構造的部分型で受けるので、テストは合成データで書ける。
 */

export type PsdPixels = {
  width: number;
  height: number;
  /** RGBA。8bit以外（16/32bit PSD）はサーバー側で8bitへ変換する */
  data: Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array;
};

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
  /** テキストレイヤー情報（Phase 1 ではラスタライズだが警告に使う） */
  text?: unknown;
  /** スマートオブジェクト */
  placedLayer?: unknown;
  effects?: unknown;
  mask?: unknown;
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

export type PsdPlanLayer = {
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
  pixels: PsdPixels;
};

export type PsdPlan = {
  canvas: { width: number; height: number };
  /** 下から上の順（Layer Studio の layerOrder と同じ） */
  layers: PsdPlanLayer[];
  /** 合成プレビュー。「PSD参照」非表示レイヤーとして添付する */
  reference: PsdPixels | null;
  warnings: string[];
};

export const PSD_MAX_DIMENSION = 32_768;

const BLEND_MAP: Record<string, PsdPlanLayer['blendMode']> = {
  normal: 'normal',
  'pass through': 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
};

function nodeLabel(node: PsdNode, fallback: string): string {
  const name = node.name?.trim();
  return name && name.length > 0 ? name.slice(0, 120) : fallback;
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
    if (!pixels || pixels.width < 1 || pixels.height < 1 || width < 1 || height < 1) {
      warnings.push(`「${label}」: 空のレイヤーのためスキップしました`);
      return;
    }

    if (node.text !== undefined) warnings.push(`「${label}」: テキストレイヤーを画像として取り込みました（Phase 1）`);
    else if (node.placedLayer !== undefined) warnings.push(`「${label}」: スマートオブジェクトを画像として取り込みました`);
    if (node.effects !== undefined) warnings.push(`「${label}」: レイヤー効果は反映されない場合があります`);
    if (node.mask !== undefined) warnings.push(`「${label}」: レイヤーマスクは未反映です（Phase 1）`);

    const blendSource = node.blendMode ?? 'normal';
    const blendMode = BLEND_MAP[blendSource];
    if (blendMode === undefined && blendSource !== 'normal') {
      warnings.push(`「${label}」: ブレンドモード「${blendSource}」は未対応のため通常にしました`);
    }

    layers.push({
      name: label,
      x: node.left ?? 0,
      y: node.top ?? 0,
      // レイヤー境界と pixel 寸法がズレることがあるため pixel 側を信じる
      width: pixels.width,
      height: pixels.height,
      opacity: Math.max(0, Math.min(1, (node.opacity ?? 1) * (node.fillOpacity ?? 1) * context.opacity)),
      visible: !(node.hidden === true || context.hidden),
      clipToBelow: node.clipping === true,
      blendMode: blendMode ?? 'normal',
      groupKey: context.groupKey,
      pixels,
    });
  };

  (psd.children ?? []).forEach((node, index) => visit(node, index, { groupKey: null, namePrefix: '', hidden: false, opacity: 1 }));

  if (layers.length === 0) {
    if (!psd.imageData) throw new Error('取り込めるレイヤーが見つかりませんでした');
    warnings.push('レイヤー情報がないため、統合画像1枚として取り込みました');
    layers.push({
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
