import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { AssetRef, CommandBatch, DocumentEnvelope } from '@layer-studio/core';

export type ApiErrorBody = {
  error?: {
    code?: string;
    message?: string;
    currentRevision?: number;
  };
};

export class CliApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly currentRevision?: number,
  ) {
    super(message);
    this.name = 'CliApiError';
  }
}

export class StudioClient {
  constructor(readonly baseUrl: string) {}

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/v1${path}`, {
        ...init,
        headers: {
          ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
          ...init?.headers,
        },
      });
    } catch (error) {
      throw new CliApiError(error instanceof Error ? error.message : 'サーバーへ接続できません', 0, 'CONNECTION');
    }

    if (!response.ok) {
      let body: ApiErrorBody = {};
      try { body = await response.json() as ApiErrorBody; } catch { /* no structured body */ }
      throw new CliApiError(
        body.error?.message ?? `HTTP ${response.status}`,
        response.status,
        body.error?.code,
        body.error?.currentRevision,
      );
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  listDocuments() {
    return this.request<{ documents: unknown[] }>('/documents');
  }

  createDocument(input: { name?: string; width?: number; height?: number; background?: string }) {
    return this.request<DocumentEnvelope>('/documents', { method: 'POST', body: JSON.stringify(input) });
  }

  getDocument(id: string) {
    return this.request<DocumentEnvelope>(`/documents/${id}`);
  }

  sendCommands(id: string, batch: CommandBatch) {
    return this.request<DocumentEnvelope>(`/documents/${id}/commands`, {
      method: 'POST',
      body: JSON.stringify(batch),
    });
  }

  history(id: string, direction: 'undo' | 'redo', clientId: string, baseRevision: number) {
    return this.request<DocumentEnvelope>(`/documents/${id}/history/${direction}`, {
      method: 'POST',
      body: JSON.stringify({ clientId, baseRevision }),
    });
  }

  async uploadAsset(filePath: string): Promise<AssetRef> {
    const bytes = await readFile(filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes]), basename(filePath));
    const result = await this.request<{ asset: AssetRef }>('/assets', { method: 'POST', body: form });
    return result.asset;
  }

  async importProject(filePath: string): Promise<DocumentEnvelope> {
    const bytes = await readFile(filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'application/json' }), basename(filePath));
    return this.request<DocumentEnvelope>('/import', { method: 'POST', body: form });
  }
}
