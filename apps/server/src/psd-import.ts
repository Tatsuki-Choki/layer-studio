import { basename, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { initializeCanvas, readPsd } from 'ag-psd';
import sharp from 'sharp';
import {
  createDocument,
  createLayer,
  planPsdImport,
  validateDocument,
  type BlendMode,
  type DocumentEnvelope,
  type PsdPixels,
} from '@layer-studio/core';
import type { AssetStore } from './assets.js';
import { ApiError } from './errors.js';
import type { StudioRepository } from './repository.js';

// ag-psd はデフォルトで DOM の canvas に依存する。useImageData で読む限り必要なのは
// createImageData だけなので、純JS実装を注入して Node で動かす（HTML canvas 不要）。
initializeCanvas(
  () => { throw new Error('canvas rendering is not available on the server'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' } as ImageData),
);

/** マルチパートで届いたファイルがPSD/PSBかどうか（拡張子とマジックナンバーの両方で判定） */
export function looksLikePsd(filename: string, buffer: Buffer): boolean {
  const extension = extname(filename).toLowerCase();
  if (extension === '.psd' || extension === '.psb') return true;
  return buffer.length >= 4 && buffer.toString('latin1', 0, 4) === '8BPS';
}

/** 16/32bit PSDのピクセルも8bit RGBAへ正規化する（要件: sRGB 8bitへ変換） */
function toRgba8(pixels: PsdPixels): Buffer {
  const { data } = pixels;
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  const out = Buffer.allocUnsafe(data.length);
  if (data instanceof Uint16Array) {
    for (let i = 0; i < data.length; i += 1) out[i] = data[i]! >> 8;
  } else {
    for (let i = 0; i < data.length; i += 1) out[i] = Math.max(0, Math.min(255, Math.round(data[i]! * 255)));
  }
  return out;
}

function toPng(pixels: PsdPixels): Promise<Buffer> {
  return sharp(toRgba8(pixels), { raw: { width: pixels.width, height: pixels.height, channels: 4 } }).png().toBuffer();
}

export async function importPsd(
  buffer: Buffer,
  filename: string,
  repository: StudioRepository,
  store: AssetStore,
): Promise<{ envelope: DocumentEnvelope; warnings: string[] }> {
  let parsed;
  try {
    parsed = readPsd(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
      useImageData: true,
      skipThumbnail: true,
      skipLinkedFilesData: true,
    });
  } catch (error) {
    throw new ApiError(400, 'BAD_REQUEST', `PSDを読み取れませんでした: ${error instanceof Error ? error.message : String(error)}`);
  }

  let plan;
  try {
    plan = planPsdImport(parsed);
  } catch (error) {
    throw new ApiError(400, 'BAD_REQUEST', error instanceof Error ? error.message : 'PSDを変換できませんでした');
  }
  const warnings = [...plan.warnings];

  const name = basename(filename, extname(filename)) || '読み込んだPSD';
  const document = createDocument({ name, width: plan.canvas.width, height: plan.canvas.height });
  const page = document.pages[0]!;
  const groupIds = new Map<string, string>();

  // 合成プレビューを最背面の非表示レイヤーとして残す（目視比較用）
  if (plan.reference) {
    try {
      const asset = await store.save(await toPng(plan.reference), `${name}-psd-reference.png`);
      document.assets[asset.id] = asset;
      const layer = createLayer('image', {
        assetId: asset.id,
        name: 'PSD参照（元の見た目）',
        x: 0,
        y: 0,
        width: plan.canvas.width,
        height: plan.canvas.height,
        visible: false,
        locked: true,
      });
      page.layers[layer.id] = layer;
      page.layerOrder.push(layer.id);
    } catch (error) {
      warnings.push(`合成プレビューを添付できませんでした: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  for (const planLayer of plan.layers) {
    let groupId: string | undefined;
    if (planLayer.groupKey) {
      groupId = groupIds.get(planLayer.groupKey) ?? randomUUID();
      groupIds.set(planLayer.groupKey, groupId);
    }
    const common = {
      name: planLayer.name,
      x: planLayer.x,
      y: planLayer.y,
      width: planLayer.width,
      height: planLayer.height,
      opacity: planLayer.opacity,
      visible: planLayer.visible,
      ...(planLayer.clipToBelow ? { clipToBelow: true } : {}),
      ...(planLayer.blendMode !== 'normal' ? { blendMode: planLayer.blendMode as BlendMode } : {}),
      ...(groupId ? { groupId } : {}),
    };

    let layer;
    if (planLayer.kind === 'text') {
      layer = createLayer('text', {
        ...common,
        text: planLayer.text,
        fontFamily: planLayer.fontFamily,
        fontSize: planLayer.fontSize,
        fontWeight: planLayer.fontWeight,
        lineHeight: planLayer.lineHeight,
        letterSpacing: planLayer.letterSpacing,
        textAlign: planLayer.textAlign,
        fill: planLayer.fill,
        ...(planLayer.writingMode === 'vertical' ? { writingMode: 'vertical' as const } : {}),
        ...(planLayer.strokes ? { strokes: planLayer.strokes } : {}),
        ...(planLayer.shadow ? { dropShadow: { enabled: true, ...planLayer.shadow } } : {}),
        ...(planLayer.outerGlow ? { outerGlow: { enabled: true, ...planLayer.outerGlow } } : {}),
      });
    } else if (planLayer.kind === 'rectangle' || planLayer.kind === 'ellipse') {
      layer = createLayer(planLayer.kind, {
        ...common,
        fill: planLayer.fill,
        ...(planLayer.stroke ? { stroke: planLayer.stroke, strokeWidth: planLayer.strokeWidth } : { strokeWidth: 0 }),
        ...(planLayer.kind === 'rectangle' ? { cornerRadius: planLayer.cornerRadius } : {}),
        ...(planLayer.shadow ? { dropShadow: { enabled: true, ...planLayer.shadow } } : {}),
      });
    } else {
      let assetId: string;
      try {
        const asset = await store.save(await toPng(planLayer.pixels), `${name}-${planLayer.name}.png`);
        document.assets[asset.id] = asset;
        assetId = asset.id;
      } catch (error) {
        warnings.push(`「${planLayer.name}」: 画像化に失敗したためスキップしました（${error instanceof Error ? error.message : String(error)}）`);
        continue;
      }
      layer = createLayer('image', { ...common, assetId });
    }
    page.layers[layer.id] = layer;
    page.layerOrder.push(layer.id);
  }

  if (page.layerOrder.length === 0) {
    throw new ApiError(422, 'UNSUPPORTED_MEDIA_TYPE', '取り込めるレイヤーがありませんでした');
  }

  // 画像化失敗でグループが1枚だけになった場合は不変条件（2枚以上）を守るため解除する
  const groupCounts = new Map<string, number>();
  for (const layer of Object.values(page.layers)) {
    if (layer.groupId) groupCounts.set(layer.groupId, (groupCounts.get(layer.groupId) ?? 0) + 1);
  }
  for (const layer of Object.values(page.layers)) {
    if (layer.groupId && (groupCounts.get(layer.groupId) ?? 0) < 2) delete layer.groupId;
  }

  const envelope = repository.createDocument(validateDocument(document));
  return { envelope, warnings };
}
