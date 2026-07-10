import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import type { AssetRef } from '@layer-studio/core';
import { ApiError } from './errors.js';
import { StudioRepository, type StoredAsset } from './repository.js';

const MAX_FILE_SIZE = 25 * 1024 * 1024;
const MAX_DIMENSION = 8_192;

const mimeByFormat = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

const extensionByMime: Record<StoredAsset['mimeType'], string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

export function toAssetRef(asset: StoredAsset): AssetRef {
  return {
    id: asset.id,
    sha256: asset.sha256,
    mimeType: asset.mimeType,
    width: asset.width,
    height: asset.height,
    size: asset.size,
    name: asset.name,
  };
}

export class AssetStore {
  constructor(
    private readonly directory: string,
    private readonly repository: StudioRepository,
  ) {}

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
  }

  async save(
    buffer: Buffer,
    name: string,
    preferredId: string = randomUUID(),
    expected?: AssetRef,
  ): Promise<AssetRef> {
    if (buffer.length === 0) throw new ApiError(400, 'BAD_REQUEST', 'The image is empty');
    if (buffer.length > MAX_FILE_SIZE) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Images must be 25 MB or smaller');
    }

    let metadata: sharp.Metadata;
    try {
      metadata = await sharp(buffer, { limitInputPixels: MAX_DIMENSION * MAX_DIMENSION }).metadata();
    } catch {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only PNG, JPEG, and WebP images are supported');
    }

    const format = metadata.format as keyof typeof mimeByFormat | undefined;
    const mimeType = format ? mimeByFormat[format] : undefined;
    if (!mimeType || !metadata.width || !metadata.height) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only PNG, JPEG, and WebP images are supported');
    }
    if (metadata.width > MAX_DIMENSION || metadata.height > MAX_DIMENSION) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Image dimensions must not exceed 8192 px');
    }

    const sha256 = createHash('sha256').update(buffer).digest('hex');
    if (expected && (
      expected.sha256 !== sha256
      || expected.mimeType !== mimeType
      || expected.width !== metadata.width
      || expected.height !== metadata.height
      || expected.size !== buffer.length
    )) {
      throw new ApiError(400, 'BAD_REQUEST', `Imported asset does not match its manifest: ${expected.id}`);
    }

    const existing = this.repository.getAssetBySha(sha256);
    if (existing) return toAssetRef(existing);

    const filePath = join(this.directory, `${sha256}${extensionByMime[mimeType]}`);
    try {
      await writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    }

    return toAssetRef(this.repository.saveAsset({
      id: preferredId,
      sha256,
      mimeType,
      width: metadata.width,
      height: metadata.height,
      size: buffer.length,
      name: cleanName(name, mimeType),
      filePath,
    }));
  }

  list(): AssetRef[] {
    return this.repository.listAssets().map(toAssetRef);
  }

  get(id: string): StoredAsset {
    return this.repository.getAsset(id);
  }

  async read(id: string): Promise<Buffer> {
    return readFile(this.get(id).filePath);
  }

  async dataUrl(id: string): Promise<string> {
    const asset = this.get(id);
    const data = await readFile(asset.filePath);
    return `data:${asset.mimeType};base64,${data.toString('base64')}`;
  }
}

function cleanName(name: string, mimeType: StoredAsset['mimeType']): string {
  const candidate = name.trim().replace(/[\\/\0]/g, '-').slice(0, 255);
  if (candidate) return candidate;
  return `image${extensionByMime[mimeType]}`;
}

export function decodeAssetData(value: string): Buffer {
  const dataUrl = /^data:[^;]+;base64,(.*)$/s.exec(value);
  const encoded = dataUrl?.[1] ?? value;
  if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(encoded.replace(/\s/g, ''))) {
    throw new ApiError(400, 'BAD_REQUEST', 'Invalid base64 asset data');
  }
  return Buffer.from(encoded, 'base64');
}

export function looksLikeJson(filename: string, mimeType: string): boolean {
  return mimeType === 'application/json' || extname(filename).toLowerCase() === '.json';
}
