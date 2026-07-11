import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import WebSocket from 'ws';
import { createLayer, type CommandBatch, type DocumentEnvelope } from '@layer-studio/core';
import { buildServer } from './server.js';

type TestContext = {
  app: Awaited<ReturnType<typeof buildServer>>;
  directory: string;
  baseUrl: string;
};

let context: TestContext;

async function start(directory: string): Promise<TestContext> {
  const app = await buildServer({
    databasePath: join(directory, 'studio.sqlite'),
    assetsDir: join(directory, 'assets'),
    webRoot: false,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing server address');
  return { app, directory, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function request<T>(path: string, init?: RequestInit): Promise<{ response: Response; body: T }> {
  const response = await fetch(`${context.baseUrl}/api/v1${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
      ...init?.headers,
    },
  });
  const body = await response.json() as T;
  return { response, body };
}

async function createDocument(): Promise<DocumentEnvelope> {
  const { response, body } = await request<DocumentEnvelope>('/documents', {
    method: 'POST',
    body: JSON.stringify({ name: '母の日テスト', width: 640, height: 480 }),
  });
  expect(response.status).toBe(201);
  return body;
}

beforeEach(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'layer-studio-server-'));
  context = await start(directory);
});

afterEach(async () => {
  await context.app.close();
  await rm(context.directory, { recursive: true, force: true });
});

describe('Layer Studio API', () => {
  it('archives documents outside the active list and restores them', async () => {
    const created = await createDocument();
    const archived = await request<DocumentEnvelope & { archivedAt: string }>(`/documents/${created.document.id}/archive`, {
      method: 'POST', body: JSON.stringify({ archived: true }),
    });
    expect(archived.response.status).toBe(200);
    expect(archived.body.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const activeList = await request<{ documents: Array<DocumentEnvelope & { archivedAt: string | null }> }>('/documents');
    expect(activeList.body.documents).toHaveLength(0);
    const archivedList = await request<{ documents: Array<DocumentEnvelope & { archivedAt: string | null }> }>('/documents?archived=true');
    expect(archivedList.body.documents.map((item) => item.document.id)).toEqual([created.document.id]);

    const restored = await request<DocumentEnvelope & { archivedAt: null }>(`/documents/${created.document.id}/archive`, {
      method: 'POST', body: JSON.stringify({ archived: false }),
    });
    expect(restored.body.archivedAt).toBeNull();
    const restoredList = await request<{ documents: Array<DocumentEnvelope> }>('/documents');
    expect(restoredList.body.documents.map((item) => item.document.id)).toEqual([created.document.id]);
  });

  it('applies idempotent commands, rejects stale revisions, and restores history', async () => {
    const created = await createDocument();
    const layer = createLayer('text', { text: 'APIから追加' });
    const batch: CommandBatch = {
      commandId: randomUUID(),
      clientId: randomUUID(),
      baseRevision: 0,
      commands: [{ type: 'layer.create', layer }],
    };

    const first = await request<DocumentEnvelope>(`/documents/${created.document.id}/commands`, {
      method: 'POST', body: JSON.stringify(batch),
    });
    expect(first.response.status).toBe(200);
    expect(first.body.revision).toBe(1);
    expect(first.body.document.pages[0]!.layerOrder).toEqual([layer.id]);

    const replay = await request<DocumentEnvelope>(`/documents/${created.document.id}/commands`, {
      method: 'POST', body: JSON.stringify(batch),
    });
    expect(replay.body).toEqual(first.body);

    const stale = await request<{ error: { code: string; currentRevision: number } }>(`/documents/${created.document.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({ ...batch, commandId: randomUUID() }),
    });
    expect(stale.response.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'REVISION_CONFLICT', currentRevision: 1 });

    const undone = await request<DocumentEnvelope>(`/documents/${created.document.id}/history/undo`, {
      method: 'POST', body: JSON.stringify({ baseRevision: 1, clientId: randomUUID() }),
    });
    expect(undone.body.revision).toBe(2);
    expect(undone.body.document.pages[0]!.layerOrder).toEqual([]);

    const redone = await request<DocumentEnvelope>(`/documents/${created.document.id}/history/redo`, {
      method: 'POST', body: JSON.stringify({ baseRevision: 2, clientId: randomUUID() }),
    });
    expect(redone.body.revision).toBe(3);
    expect(redone.body.document.pages[0]!.layerOrder).toEqual([layer.id]);
  });

  it('persists snapshots and history across a restart', async () => {
    const created = await createDocument();
    const layer = createLayer('rectangle');
    await request(`/documents/${created.document.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({
        commandId: randomUUID(), clientId: randomUUID(), baseRevision: 0,
        commands: [{ type: 'layer.create', layer }],
      }),
    });

    await context.app.close();
    context = await start(context.directory);
    const loaded = await request<DocumentEnvelope>(`/documents/${created.document.id}`);
    expect(loaded.body.revision).toBe(1);
    expect(loaded.body.document.pages[0]!.layers[layer.id]).toEqual(layer);

    const undone = await request<DocumentEnvelope>(`/documents/${created.document.id}/history/undo`, {
      method: 'POST', body: JSON.stringify({ baseRevision: 1 }),
    });
    expect(undone.body.document.pages[0]!.layerOrder).toEqual([]);
  });

  it('deduplicates image assets and exports SVG and scaled PNG', async () => {
    const image = await sharp({ create: { width: 8, height: 6, channels: 4, background: '#4f6df5' } }).png().toBuffer();
    const upload = async () => {
      const form = new FormData();
      form.append('file', new Blob([Uint8Array.from(image).buffer], { type: 'image/png' }), 'sample.png');
      return request<{ asset: any }>('/assets', { method: 'POST', body: form });
    };
    const first = await upload();
    const second = await upload();
    expect(first.response.status).toBe(201);
    expect(second.body.asset.id).toBe(first.body.asset.id);

    const created = await createDocument();
    const layer = createLayer('image', {
      assetId: first.body.asset.id,
      width: 320,
      height: 240,
    });
    const commands: CommandBatch = {
      commandId: randomUUID(), clientId: randomUUID(), baseRevision: 0,
      commands: [
        { type: 'asset.attach', asset: first.body.asset },
        { type: 'layer.create', layer },
      ],
    };
    const changed = await request(`/documents/${created.document.id}/commands`, {
      method: 'POST', body: JSON.stringify(commands),
    });
    expect(changed.response.status).toBe(200);

    const svg = await fetch(`${context.baseUrl}/api/v1/documents/${created.document.id}/export?format=svg`);
    expect(svg.headers.get('content-type')).toContain('image/svg+xml');
    expect(await svg.text()).toContain('data:image/png;base64');

    const png = await fetch(`${context.baseUrl}/api/v1/documents/${created.document.id}/export?format=png&scale=2`);
    const metadata = await sharp(Buffer.from(await png.arrayBuffer())).metadata();
    expect(metadata).toMatchObject({ width: 1280, height: 960, format: 'png' });
  });

  it('imports a PSD as rasterized layers with groups, clipping, and warnings', async () => {
    const { writePsdBuffer } = await import('ag-psd');
    const rgba = (width: number, height: number, color: [number, number, number, number]) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < data.length; i += 4) data.set(color, i);
      return { width, height, data };
    };
    const psd = writePsdBuffer({
      width: 200,
      height: 150,
      imageData: rgba(200, 150, [255, 255, 255, 255]) as unknown as ImageData,
      children: [
        { name: '背景', left: 0, top: 0, right: 200, bottom: 150, imageData: rgba(200, 150, [10, 20, 30, 255]) as unknown as ImageData },
        {
          name: 'グループ',
          opacity: 1,
          children: [
            { name: '赤', left: 10, top: 20, right: 60, bottom: 70, imageData: rgba(50, 50, [255, 0, 0, 255]) as unknown as ImageData },
            { name: '青', left: 30, top: 30, right: 80, bottom: 80, clipping: true, hidden: false, imageData: rgba(50, 50, [0, 0, 255, 255]) as unknown as ImageData },
          ],
        },
        { name: '非表示', left: 0, top: 0, right: 20, bottom: 20, hidden: true, imageData: rgba(20, 20, [0, 255, 0, 128]) as unknown as ImageData },
      ],
    });

    const form = new FormData();
    form.append('file', new Blob([Uint8Array.from(psd).buffer]), 'テスト.psd');
    const { response, body } = await request<DocumentEnvelope & { importWarnings?: string[] }>('/import', { method: 'POST', body: form });
    expect(response.status).toBe(201);
    expect(body.document.name).toBe('テスト');

    const page = body.document.pages[0]!;
    expect(page.canvas).toMatchObject({ width: 200, height: 150 });
    const layers = page.layerOrder.map((id) => page.layers[id]!);
    expect(layers.map((layer) => layer.name)).toEqual(['PSD参照（元の見た目）', '背景', 'グループ/赤', 'グループ/青', '非表示']);
    const [reference, , red, blue, hidden] = layers;
    expect(reference).toMatchObject({ visible: false, locked: true });
    expect(red).toMatchObject({ x: 10, y: 20, width: 50, height: 50 });
    expect(blue!.clipToBelow).toBe(true);
    expect(blue!.groupId).toBe(red!.groupId);
    expect(red!.groupId).toBeTruthy();
    expect(hidden!.visible).toBe(false);

    // 書き出しまで通ること（受け入れ基準）
    const png = await fetch(`${context.baseUrl}/api/v1/documents/${body.document.id}/export?format=png`);
    expect(png.status).toBe(200);
    const metadata = await sharp(Buffer.from(await png.arrayBuffer())).metadata();
    expect(metadata).toMatchObject({ width: 200, height: 150 });
  });

  it('round-trips a portable JSON project and assigns a new id on collision', async () => {
    const created = await createDocument();
    const exported = await fetch(`${context.baseUrl}/api/v1/documents/${created.document.id}/export?format=json`);
    const exportedData = await exported.arrayBuffer();
    const bundle = JSON.parse(Buffer.from(exportedData).toString('utf8'));
    expect(bundle).toMatchObject({ version: 3, document: { schemaVersion: 3 } });
    const form = new FormData();
    form.append('file', new Blob([exportedData], { type: 'application/json' }), 'project.json');
    const imported = await request<DocumentEnvelope>('/import', { method: 'POST', body: form });
    expect(imported.response.status).toBe(201);
    expect(imported.body.document.id).not.toBe(created.document.id);
    expect(imported.body.document.pages[0]!.canvas).toEqual(created.document.pages[0]!.canvas);
  });

  it('broadcasts snapshots and commits over WebSocket', async () => {
    const created = await createDocument();
    const socket = new WebSocket(context.baseUrl.replace('http', 'ws') + `/api/v1/documents/${created.document.id}/events`);
    const nextMessage = () => new Promise<any>((resolvePromise, reject) => {
      socket.once('message', (data) => resolvePromise(JSON.parse(String(data))));
      socket.once('error', reject);
    });
    const snapshot = await nextMessage();
    expect(snapshot).toMatchObject({ type: 'snapshot', revision: 0 });

    const commitPromise = nextMessage();
    const layer = createLayer('ellipse');
    await request(`/documents/${created.document.id}/commands`, {
      method: 'POST',
      body: JSON.stringify({
        commandId: randomUUID(), clientId: randomUUID(), baseRevision: 0,
        commands: [{ type: 'layer.create', layer }],
      }),
    });
    const commit = await commitPromise;
    expect(commit).toMatchObject({ type: 'commit', revision: 1 });
    socket.close();
  });

  it('rejects non-local browser origins', async () => {
    const response = await context.app.inject({
      method: 'GET', url: '/api/v1/documents', headers: { origin: 'https://evil.example' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('ORIGIN_NOT_ALLOWED');
  });
});
