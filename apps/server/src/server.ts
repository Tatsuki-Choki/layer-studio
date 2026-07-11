import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import {
  DomainError,
  commandBatchSchema,
  createDocument,
  createLayer,
  projectBundleSchema,
  uuidSchema,
  validateDocument,
  type AssetRef,
  type DocumentEnvelope,
  type DocumentV1,
  type ProjectBundleV1,
} from '@layer-studio/core';
import { renderDocumentToSvg } from '@layer-studio/renderer';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { z, ZodError } from 'zod';
import { AssetStore, decodeAssetData, looksLikeJson, toAssetRef } from './assets.js';
import { ApiError } from './errors.js';
import { importPsd, looksLikePsd } from './psd-import.js';
import { StudioRepository } from './repository.js';

export type BuildServerOptions = {
  databasePath?: string;
  assetsDir?: string;
  logger?: boolean;
  webRoot?: string | false;
};

type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'close' | 'error', listener: () => void): void;
};

const createDocumentBodySchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  width: z.number().finite().min(1).max(32_768).optional(),
  height: z.number().finite().min(1).max(32_768).optional(),
  background: z.string().min(1).max(128).optional(),
}).default({});

const historyBodySchema = z.object({
  baseRevision: z.number().int().min(0),
  clientId: uuidSchema.optional(),
  commandId: uuidSchema.optional(),
});

const archiveBodySchema = z.object({ archived: z.boolean() });

/* ---- 被写体切り抜き（RMBG-1.4・サーバー内推論、モデルは初回のみ取得しキャッシュ） ---- */

let rmbgSession: Promise<{ model: any; processor: any; RawImage: any }> | undefined;

async function loadRmbg() {
  rmbgSession ??= (async () => {
    const { AutoModel, AutoProcessor, RawImage } = await import('@huggingface/transformers');
    // 注意: q8 量子化は RMBG-1.4 のマスクを破壊するため fp32 を使う
    const model = await AutoModel.from_pretrained('briaai/RMBG-1.4', {
      config: { model_type: 'custom' } as never,
      dtype: 'fp32',
    });
    const processor = await AutoProcessor.from_pretrained('briaai/RMBG-1.4', {
      config: {
        do_normalize: true,
        do_pad: false,
        do_rescale: true,
        do_resize: true,
        image_mean: [0.5, 0.5, 0.5],
        image_std: [1, 1, 1],
        feature_extractor_type: 'ImageFeatureExtractor',
        resample: 2,
        rescale_factor: 0.00392156862745098,
        size: { width: 1024, height: 1024 },
      } as never,
    });
    return { model, processor, RawImage };
  })();
  return rmbgSession;
}

async function removeBackgroundMask(filePath: string): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { model, processor, RawImage } = await loadRmbg();
  const image = await RawImage.read(filePath);
  const { pixel_values } = await processor(image);
  const { output } = await model({ input: pixel_values });
  const maskImage = await RawImage.fromTensor(output[0].mul(255).to('uint8'));
  return { data: maskImage.data as Uint8Array, width: maskImage.width, height: maskImage.height };
}

const exportQuerySchema = z.object({
  format: z.enum(['json', 'svg', 'png']).default('json'),
  scale: z.coerce.number().int().refine((value) => value === 1 || value === 2).default(1),
  pageId: uuidSchema.optional(),
});

const OPEN_SOCKET = 1;

export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const home = process.env.HOME ?? process.cwd();
  const databasePath = options.databasePath ?? resolve(home, '.layer-studio', 'studio.sqlite');
  const assetsDir = options.assetsDir ?? resolve(home, '.layer-studio', 'assets');
  await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 });

  const repository = new StudioRepository(databasePath);
  const assetStore = new AssetStore(assetsDir, repository);
  await assetStore.initialize();

  const app = Fastify({ logger: options.logger ?? false });
  const sockets = new Map<string, Set<SocketLike>>();

  await app.register(websocket);
  await app.register(multipart, {
    // PSDインポート（要件: 200MBまで）に合わせた上限
    limits: { files: 1, fileSize: 220 * 1024 * 1024, fields: 16 },
  });

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && !isLocalOrigin(origin)) {
      return reply.code(403).send({
        error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Only localhost origins are allowed' },
      });
    }
    if (origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Headers', 'Content-Type');
      reply.header('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    }
  });

  app.options('*', async (_request, reply) => reply.code(204).send());

  app.get<{ Querystring: { archived?: string } }>('/api/v1/documents', async (request) => ({
    documents: repository.listDocuments(request.query.archived === 'true'),
  }));

  app.post('/api/v1/documents', async (request, reply) => {
    const body = createDocumentBodySchema.parse(request.body ?? {});
    const result = repository.createDocument(createDocument({
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.width === undefined ? {} : { width: body.width }),
      ...(body.height === undefined ? {} : { height: body.height }),
      ...(body.background === undefined ? {} : { background: body.background }),
    }));
    return reply.code(201).send(result);
  });

  app.get<{ Params: { id: string } }>('/api/v1/documents/:id', async (request) => {
    const id = uuidSchema.parse(request.params.id);
    return repository.getDocument(id);
  });

  app.delete<{ Params: { id: string } }>('/api/v1/documents/:id', async (request, reply) => {
    const id = uuidSchema.parse(request.params.id);
    repository.deleteDocument(id);
    for (const socket of sockets.get(id) ?? []) socket.close(1000, 'Document deleted');
    sockets.delete(id);
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/v1/documents/:id/archive', async (request) => {
    const id = uuidSchema.parse(request.params.id);
    const body = archiveBodySchema.parse(request.body);
    return repository.setDocumentArchived(id, body.archived);
  });

  app.post<{ Params: { id: string } }>('/api/v1/documents/:id/commands', async (request) => {
    const id = uuidSchema.parse(request.params.id);
    const batch = commandBatchSchema.parse(request.body);
    validateAttachedAssets(batch.commands, assetStore);
    const result = repository.applyBatch(id, batch);
    if (!result.replayed) broadcast(id, { type: 'commit', ...result.envelope });
    return result.envelope;
  });

  app.post<{ Params: { id: string } }>('/api/v1/documents/:id/history/undo', async (request) => {
    const id = uuidSchema.parse(request.params.id);
    const body = historyBodySchema.parse(request.body);
    const result = repository.undo(id, body.baseRevision);
    broadcast(id, { type: 'commit', ...result });
    return result;
  });

  app.post<{ Params: { id: string } }>('/api/v1/documents/:id/history/redo', async (request) => {
    const id = uuidSchema.parse(request.params.id);
    const body = historyBodySchema.parse(request.body);
    const result = repository.redo(id, body.baseRevision);
    broadcast(id, { type: 'commit', ...result });
    return result;
  });

  app.get('/api/v1/assets', async () => ({ assets: assetStore.list() }));

  app.post('/api/v1/assets', async (request, reply) => {
    if (!request.isMultipart()) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use multipart/form-data with a file field');
    }
    const upload = await request.file();
    if (!upload) throw new ApiError(400, 'BAD_REQUEST', 'A file is required');
    const asset = await assetStore.save(await upload.toBuffer(), upload.filename);
    return reply.code(201).send({ asset });
  });

  app.get<{ Params: { id: string } }>('/api/v1/assets/:id', async (request, reply) => {
    const id = uuidSchema.parse(request.params.id);
    const asset = assetStore.get(id);
    reply.type(asset.mimeType);
    reply.header('Content-Length', asset.size);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.send(await readFile(asset.filePath));
  });

  app.post<{ Params: { id: string } }>('/api/v1/assets/:id/cutout', async (request, reply) => {
    const id = uuidSchema.parse(request.params.id);
    const source = assetStore.get(id);
    const mask = await removeBackgroundMask(source.filePath);
    const { data, info } = await sharp(source.filePath)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // sharp は 1ch raw をリサイズ時に 3ch へ広げるため、明示的に 1ch へ戻す
    const maskBuffer = await sharp(mask.data, { raw: { width: mask.width, height: mask.height, channels: 1 } })
      .resize(info.width, info.height, { fit: 'fill' })
      .extractChannel(0)
      .raw()
      .toBuffer();
    const composited = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
      .joinChannel(maskBuffer, { raw: { width: info.width, height: info.height, channels: 1 } })
      .png()
      .toBuffer();
    const baseName = basename(source.name, extname(source.name));
    const asset = await assetStore.save(composited, `${baseName}-cutout.png`);
    return reply.code(201).send({ asset });
  });

  app.post('/api/v1/import', async (request, reply) => {
    let result: DocumentEnvelope;
    if (request.isMultipart()) {
      const upload = await request.file();
      if (!upload) throw new ApiError(400, 'BAD_REQUEST', 'A project or image file is required');
      const buffer = await upload.toBuffer();
      if (looksLikeJson(upload.filename, upload.mimetype)) {
        result = await importProject(parseProject(buffer), repository, assetStore);
      } else if (looksLikePsd(upload.filename, buffer)) {
        const imported = await importPsd(buffer, upload.filename, repository, assetStore);
        return reply.code(201).send({ ...imported.envelope, importWarnings: imported.warnings });
      } else {
        result = await importImage(buffer, upload.filename, repository, assetStore);
      }
    } else {
      const candidate = request.body && typeof request.body === 'object' && 'bundle' in request.body
        ? (request.body as { bundle: unknown }).bundle
        : request.body;
      result = await importProject(projectBundleSchema.parse(candidate), repository, assetStore);
    }
    return reply.code(201).send(result);
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, unknown> }>(
    '/api/v1/documents/:id/export',
    async (request, reply) => {
      const id = uuidSchema.parse(request.params.id);
      const query = exportQuerySchema.parse(request.query);
      const current = repository.getDocument(id);
      const safeName = fileSafeName(current.document.name);

      if (query.format === 'json') {
        const bundle = await exportProject(current.document, assetStore);
        reply.type('application/json; charset=utf-8');
        reply.header('Content-Disposition', attachmentHeader(safeName, 'layer.json'));
        return reply.send(JSON.stringify(bundle, null, 2));
      }

      const page = query.pageId ? current.document.pages.find((candidate) => candidate.id === query.pageId) : current.document.pages[0];
      if (!page) throw new ApiError(404, 'NOT_FOUND', `Page not found: ${query.pageId}`);
      // 同一アセットが複数回参照される（クリップマスク＋本体、共有アセット）ため、書き出し1回分だけメモ化する
      const dataUrlCache = new Map<string, Promise<string>>();
      const resolveAsset = (assetId: string) => {
        let cached = dataUrlCache.get(assetId);
        if (!cached) {
          cached = assetStore.dataUrl(assetId);
          dataUrlCache.set(assetId, cached);
        }
        return cached;
      };
      const svg = await renderDocumentToSvg(current.document, resolveAsset, page.id);
      if (query.format === 'svg') {
        reply.type('image/svg+xml; charset=utf-8');
        reply.header('Content-Disposition', attachmentHeader(safeName, 'svg'));
        return reply.send(svg);
      }

      const width = Math.round(page.canvas.width * query.scale);
      const height = Math.round(page.canvas.height * query.scale);
      if (width > 32_768 || height > 32_768) {
        throw new ApiError(400, 'BAD_REQUEST', 'Scaled PNG dimensions must not exceed 32768 px');
      }
      const png = await sharp(Buffer.from(svg)).resize(width, height).png().toBuffer();
      reply.type('image/png');
      reply.header('Content-Disposition', attachmentHeader(`${safeName}@${query.scale}x`, 'png'));
      return reply.send(png);
    },
  );

  app.get<{ Params: { id: string } }>('/api/v1/documents/:id/events', { websocket: true }, (socket, request) => {
    const client = socket as SocketLike;
    let id: string;
    try {
      id = uuidSchema.parse(request.params.id);
      const initial = repository.getDocument(id);
      let clients = sockets.get(id);
      if (!clients) {
        clients = new Set();
        sockets.set(id, clients);
      }
      clients.add(client);
      client.send(JSON.stringify({ type: 'snapshot', ...initial }));
      const remove = () => {
        clients?.delete(client);
        if (clients?.size === 0) sockets.delete(id);
      };
      client.on('close', remove);
      client.on('error', remove);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid document';
      client.close(1008, message.slice(0, 120));
    }
  });

  function broadcast(documentId: string, payload: { type: 'commit'; revision: number; document: DocumentV1 }): void {
    const message = JSON.stringify(payload);
    for (const socket of sockets.get(documentId) ?? []) {
      if (socket.readyState === OPEN_SOCKET) socket.send(message);
    }
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      const currentRevision = error.currentRevision;
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(currentRevision === undefined ? {} : { currentRevision }),
        },
      });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: { code: 'BAD_REQUEST', message: error.issues[0]?.message ?? 'Invalid request' },
      });
    }
    if (error instanceof DomainError) {
      const statusCode = error.code === 'NOT_FOUND' ? 404 : error.code === 'LOCKED' ? 409 : 422;
      return reply.code(statusCode).send({ error: { code: error.code, message: error.message } });
    }
    const fallbackError = error instanceof Error ? error : new Error('Unknown server error');
    const statusCode = typeof error === 'object'
      && error !== null
      && 'statusCode' in error
      && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500;
    const code = statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : statusCode >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST';
    if (statusCode >= 500) app.log.error(error);
    return reply.code(statusCode).send({
      error: { code, message: statusCode >= 500 ? 'Internal server error' : fallbackError.message },
    });
  });

  app.addHook('onClose', async () => {
    repository.close();
  });

  const webRoot = options.webRoot === undefined
    ? resolve(process.cwd(), 'apps/web/dist')
    : options.webRoot;
  if (webRoot && existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot });
    app.setNotFoundHandler(async (request, reply) => {
      if (!request.url.startsWith('/api/') && request.headers.accept?.includes('text/html')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    });
  }

  return app;
}

function isLocalOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]');
  } catch {
    return false;
  }
}

function validateAttachedAssets(commands: ReadonlyArray<{ type: string; [key: string]: unknown }>, store: AssetStore): void {
  for (const command of commands) {
    if (command.type !== 'asset.attach') continue;
    const requested = command.asset as AssetRef;
    const stored = toAssetRef(store.get(requested.id));
    if (JSON.stringify(stored) !== JSON.stringify(requested)) {
      throw new ApiError(400, 'BAD_REQUEST', `Asset metadata does not match uploaded asset: ${requested.id}`);
    }
  }
}

function parseProject(buffer: Buffer): ProjectBundleV1 {
  try {
    return projectBundleSchema.parse(JSON.parse(buffer.toString('utf8')));
  } catch (error) {
    if (error instanceof ZodError) throw error;
    throw new ApiError(400, 'BAD_REQUEST', 'The project file is not valid JSON');
  }
}

async function importProject(
  bundle: ProjectBundleV1,
  repository: StudioRepository,
  store: AssetStore,
): Promise<DocumentEnvelope> {
  const document = structuredClone(bundle.document);
  const idMap = new Map<string, AssetRef>();
  for (const [oldId, manifest] of Object.entries(document.assets)) {
    const encoded = bundle.assetData[oldId];
    if (!encoded) throw new ApiError(400, 'BAD_REQUEST', `Missing asset data: ${oldId}`);
    const saved = await store.save(decodeAssetData(encoded), manifest.name, manifest.id, manifest);
    idMap.set(oldId, saved);
  }

  document.assets = {};
  for (const [oldId, saved] of idMap) document.assets[saved.id] = saved;
  for (const page of document.pages) for (const layer of Object.values(page.layers)) if (layer.type === 'image') {
    const saved = idMap.get(layer.assetId);
    if (!saved) throw new ApiError(400, 'BAD_REQUEST', `Missing image asset: ${layer.assetId}`);
    layer.assetId = saved.id;
  }

  let parsed = validateDocument(document);
  try {
    return repository.createDocument(parsed);
  } catch (error) {
    if (!(error instanceof ApiError && error.statusCode === 409)) throw error;
    const now = new Date().toISOString();
    parsed = validateDocument({ ...parsed, id: randomUUID(), createdAt: now, updatedAt: now });
    return repository.createDocument(parsed);
  }
}

async function importImage(
  buffer: Buffer,
  filename: string,
  repository: StudioRepository,
  store: AssetStore,
): Promise<DocumentEnvelope> {
  const asset = await store.save(buffer, filename);
  const name = basename(filename, extname(filename)) || '読み込んだ画像';
  const document = createDocument({ name, width: asset.width, height: asset.height });
  document.assets[asset.id] = asset;
  const layer = createLayer('image', {
    assetId: asset.id,
    name,
    x: 0,
    y: 0,
    width: asset.width,
    height: asset.height,
  });
  document.pages[0]!.layers[layer.id] = layer;
  document.pages[0]!.layerOrder.push(layer.id);
  return repository.createDocument(validateDocument(document));
}

async function exportProject(document: DocumentV1, store: AssetStore): Promise<ProjectBundleV1> {
  const assetData: Record<string, string> = {};
  for (const assetId of Object.keys(document.assets)) {
    assetData[assetId] = (await store.read(assetId)).toString('base64');
  }
  return projectBundleSchema.parse({
    format: 'layer-studio-project',
    version: 3,
    document,
    assetData,
  });
}

function fileSafeName(name: string): string {
  return name.normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'design';
}

function attachmentHeader(name: string, extension: string): string {
  const encoded = encodeURIComponent(`${name}.${extension}`);
  return `attachment; filename="layer-studio.${extension}"; filename*=UTF-8''${encoded}`;
}
