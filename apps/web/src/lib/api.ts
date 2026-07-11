import type {
  AssetRef,
  CommandBatch,
  DocumentEnvelope,
  DocumentV1,
} from '@layer-studio/core';

const API_ROOT = '/api/v1';

export type DocumentSummary = {
  id: string;
  name: string;
  revision: number;
  canvas: DocumentV1['pages'][number]['canvas'];
  firstPageId: string;
  pageCount: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
};

export type DocumentEvent = {
  type: 'snapshot' | 'commit';
  reason?: 'command' | 'undo' | 'redo';
  commandId?: string;
  clientId?: string;
  revision: number;
  document: DocumentV1;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly currentRevision?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let payload: { error?: { code?: string; message?: string; currentRevision?: number } } = {};
    try {
      payload = await response.json() as typeof payload;
    } catch {
      // The fallback below is intentionally human-readable for proxy/network errors.
    }
    throw new ApiError(
      payload.error?.message ?? `リクエストに失敗しました（${response.status}）`,
      response.status,
      payload.error?.code,
      payload.error?.currentRevision,
    );
  }

  return response.json() as Promise<T>;
}

export const studioApi = {
  async listDocuments(archived = false): Promise<DocumentSummary[]> {
    const result = await request<{ documents: Array<DocumentEnvelope & { archivedAt?: string | null }> }>(`/documents${archived ? '?archived=true' : ''}`);
    return result.documents.map(({ revision, document, archivedAt }) => ({
      id: document.id,
      name: document.name,
      revision,
      canvas: document.pages[0]!.canvas,
      firstPageId: document.pages[0]!.id,
      pageCount: document.pages.length,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      archivedAt: archivedAt ?? null,
    }));
  },

  createDocument(input: { name?: string; width: number; height: number; background?: string }) {
    return request<DocumentEnvelope>('/documents', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getDocument(id: string) {
    return request<DocumentEnvelope>(`/documents/${id}`);
  },

  async deleteDocument(id: string): Promise<void> {
    const response = await fetch(`${API_ROOT}/documents/${id}`, { method: 'DELETE' });
    if (!response.ok) throw new ApiError(`削除に失敗しました（${response.status}）`, response.status);
  },

  setDocumentArchived(id: string, archived: boolean) {
    return request<DocumentEnvelope & { archivedAt: string | null }>(`/documents/${id}/archive`, {
      method: 'POST',
      body: JSON.stringify({ archived }),
    });
  },

  sendCommands(documentId: string, batch: CommandBatch) {
    return request<DocumentEnvelope>(`/documents/${documentId}/commands`, {
      method: 'POST',
      body: JSON.stringify(batch),
    });
  },

  history(documentId: string, direction: 'undo' | 'redo', clientId: string, baseRevision: number) {
    return request<DocumentEnvelope>(`/documents/${documentId}/history/${direction}`, {
      method: 'POST',
      body: JSON.stringify({ clientId, baseRevision }),
    });
  },

  async listAssets(): Promise<AssetRef[]> {
    const result = await request<{ assets: AssetRef[] }>('/assets');
    return result.assets;
  },

  async uploadAsset(file: File): Promise<AssetRef> {
    const body = new FormData();
    body.append('file', file);
    const result = await request<{ asset: AssetRef }>('/assets', { method: 'POST', body });
    return result.asset;
  },

  async cutoutAsset(id: string): Promise<AssetRef> {
    const result = await request<{ asset: AssetRef }>(`/assets/${id}/cutout`, { method: 'POST', body: '{}' });
    return result.asset;
  },

  importFile(file: File) {
    const body = new FormData();
    body.append('file', file);
    // importWarnings はPSD取り込み時のみ付く（ラスタライズ・スキップ等の注意一覧）
    return request<DocumentEnvelope & { importWarnings?: string[] }>('/import', { method: 'POST', body });
  },

  assetUrl(assetId: string) {
    return `${API_ROOT}/assets/${assetId}`;
  },

  exportUrl(documentId: string, format: 'json' | 'svg' | 'png', scale = 1, pageId?: string) {
    const page = pageId ? `&pageId=${encodeURIComponent(pageId)}` : '';
    return `${API_ROOT}/documents/${documentId}/export?format=${format}&scale=${scale}${page}`;
  },

  subscribe(documentId: string, onEvent: (event: DocumentEvent) => void, onState?: (connected: boolean) => void) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${window.location.host}${API_ROOT}/documents/${documentId}/events`);
    socket.addEventListener('open', () => onState?.(true));
    socket.addEventListener('close', () => onState?.(false));
    socket.addEventListener('error', () => onState?.(false));
    socket.addEventListener('message', (message) => {
      try {
        onEvent(JSON.parse(String(message.data)) as DocumentEvent);
      } catch {
        // Ignore malformed messages; the HTTP snapshot remains authoritative.
      }
    });
    return () => socket.close();
  },
};
