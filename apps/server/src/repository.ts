import Database from 'better-sqlite3';
import {
  applyCommandBatch,
  gradientStopSchema,
  validateDocument,
  type CommandBatch,
  type DocumentEnvelope,
  type DocumentV1,
  type GradientStop,
} from '@layer-studio/core';
import { z } from 'zod';
import { ApiError } from './errors.js';

const gradientPresetStopsSchema = z.array(gradientStopSchema).min(1).max(32);

type DocumentRow = {
  id: string;
  revision: number;
  history_cursor: number;
  snapshot_json: string;
};

export type ListedDocument = DocumentEnvelope & { archivedAt: string | null };

type HistoryRow = {
  position: number;
  command_id: string;
  batch_json: string;
  before_json: string;
  after_json: string;
  response_revision: number;
  response_json: string;
};

export type StoredAsset = {
  id: string;
  sha256: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  size: number;
  name: string;
  filePath: string;
};

function envelope(row: Pick<DocumentRow, 'revision' | 'snapshot_json'>): DocumentEnvelope {
  return {
    revision: row.revision,
    document: validateDocument(JSON.parse(row.snapshot_json)),
  };
}

function parseDocument(json: string): DocumentV1 {
  return validateDocument(JSON.parse(json));
}

export class StudioRepository {
  readonly database: Database.Database;

  constructor(databasePath: string) {
    this.database = new Database(databasePath);
    this.database.pragma('journal_mode = WAL');
    this.database.pragma('foreign_keys = ON');
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL DEFAULT 0,
        history_cursor INTEGER NOT NULL DEFAULT 0,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        command_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        batch_json TEXT NOT NULL,
        before_json TEXT NOT NULL,
        after_json TEXT NOT NULL,
        response_revision INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(document_id, position),
        UNIQUE(document_id, command_id)
      );

      CREATE INDEX IF NOT EXISTS history_document_position
      ON history(document_id, position);

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        size INTEGER NOT NULL,
        name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    const documentColumns = this.database.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>;
    if (!documentColumns.some((column) => column.name === 'archived_at')) {
      this.database.exec('ALTER TABLE documents ADD COLUMN archived_at TEXT');
    }
  }

  close(): void {
    this.database.close();
  }

  createDocument(document: DocumentV1): DocumentEnvelope {
    const parsed = validateDocument(document);
    try {
      this.database.prepare(`
        INSERT INTO documents (id, revision, history_cursor, snapshot_json, created_at, updated_at)
        VALUES (?, 0, 0, ?, ?, ?)
      `).run(parsed.id, JSON.stringify(parsed), parsed.createdAt, parsed.updatedAt);
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', `Document already exists: ${parsed.id}`);
      }
      throw error;
    }
    return { revision: 0, document: parsed };
  }

  listDocuments(archived = false): ListedDocument[] {
    const rows = this.database.prepare(`
      SELECT revision, snapshot_json, archived_at
      FROM documents
      WHERE archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
      ORDER BY ${archived ? 'archived_at' : 'updated_at'} DESC
    `).all() as Array<Pick<DocumentRow, 'revision' | 'snapshot_json'> & { archived_at: string | null }>;
    return rows.map((row) => ({ ...envelope(row), archivedAt: row.archived_at }));
  }

  setDocumentArchived(id: string, archived: boolean): ListedDocument {
    const archivedAt = archived ? new Date().toISOString() : null;
    const result = this.database.prepare('UPDATE documents SET archived_at = ? WHERE id = ?').run(archivedAt, id);
    if (result.changes === 0) throw new ApiError(404, 'NOT_FOUND', `Document not found: ${id}`);
    return { ...this.getDocument(id), archivedAt };
  }

  getDocument(id: string): DocumentEnvelope {
    const row = this.getDocumentRow(id);
    return envelope(row);
  }

  deleteDocument(id: string): void {
    const result = this.database.prepare('DELETE FROM documents WHERE id = ?').run(id);
    if (result.changes === 0) throw new ApiError(404, 'NOT_FOUND', `Document not found: ${id}`);
  }

  private getDocumentRow(id: string): DocumentRow {
    const row = this.database.prepare(`
      SELECT id, revision, history_cursor, snapshot_json FROM documents WHERE id = ?
    `).get(id) as DocumentRow | undefined;
    if (!row) throw new ApiError(404, 'NOT_FOUND', `Document not found: ${id}`);
    return row;
  }

  applyBatch(documentId: string, batch: CommandBatch): { envelope: DocumentEnvelope; replayed: boolean } {
    return this.database.transaction(() => {
      const row = this.getDocumentRow(documentId);
      const serializedBatch = JSON.stringify(batch);
      const previous = this.database.prepare(`
        SELECT position, command_id, batch_json, before_json, after_json, response_revision, response_json
        FROM history WHERE document_id = ? AND command_id = ?
      `).get(documentId, batch.commandId) as HistoryRow | undefined;

      if (previous) {
        if (previous.batch_json !== serializedBatch) {
          throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'commandId was already used with another payload', row.revision);
        }
        return {
          envelope: JSON.parse(previous.response_json) as DocumentEnvelope,
          replayed: true,
        };
      }

      if (batch.baseRevision !== row.revision) {
        throw new ApiError(409, 'REVISION_CONFLICT', 'The document was changed by another client', row.revision);
      }

      const before = parseDocument(row.snapshot_json);
      const after = applyCommandBatch(before, batch.commands);
      const nextRevision = row.revision + 1;
      const result: DocumentEnvelope = { revision: nextRevision, document: after };
      const nextPosition = row.history_cursor + 1;

      this.database.prepare(`
        DELETE FROM history WHERE document_id = ? AND position > ?
      `).run(documentId, row.history_cursor);

      this.database.prepare(`
        INSERT INTO history (
          document_id, position, command_id, client_id, batch_json,
          before_json, after_json, response_revision, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        documentId,
        nextPosition,
        batch.commandId,
        batch.clientId,
        serializedBatch,
        JSON.stringify(before),
        JSON.stringify(after),
        nextRevision,
        JSON.stringify(result),
        after.updatedAt,
      );

      this.database.prepare(`
        UPDATE documents
        SET revision = ?, history_cursor = ?, snapshot_json = ?, updated_at = ?
        WHERE id = ?
      `).run(nextRevision, nextPosition, JSON.stringify(after), after.updatedAt, documentId);

      this.database.prepare(`
        DELETE FROM history
        WHERE document_id = ? AND position <= ?
      `).run(documentId, Math.max(0, nextPosition - 100));

      return { envelope: result, replayed: false };
    })();
  }

  undo(documentId: string, baseRevision: number): DocumentEnvelope {
    return this.restoreHistory(documentId, baseRevision, 'undo');
  }

  redo(documentId: string, baseRevision: number): DocumentEnvelope {
    return this.restoreHistory(documentId, baseRevision, 'redo');
  }

  private restoreHistory(documentId: string, baseRevision: number, direction: 'undo' | 'redo'): DocumentEnvelope {
    return this.database.transaction(() => {
      const row = this.getDocumentRow(documentId);
      if (baseRevision !== row.revision) {
        throw new ApiError(409, 'REVISION_CONFLICT', 'The document was changed by another client', row.revision);
      }

      const position = direction === 'undo' ? row.history_cursor : row.history_cursor + 1;
      const history = this.database.prepare(`
        SELECT position, command_id, batch_json, before_json, after_json, response_revision, response_json
        FROM history WHERE document_id = ? AND position = ?
      `).get(documentId, position) as HistoryRow | undefined;
      if (!history) {
        throw new ApiError(
          409,
          direction === 'undo' ? 'NOTHING_TO_UNDO' : 'NOTHING_TO_REDO',
          direction === 'undo' ? 'There is nothing to undo' : 'There is nothing to redo',
          row.revision,
        );
      }

      const now = new Date().toISOString();
      const restored = parseDocument(direction === 'undo' ? history.before_json : history.after_json);
      restored.updatedAt = now;
      const nextRevision = row.revision + 1;
      const nextCursor = direction === 'undo' ? position - 1 : position;
      this.database.prepare(`
        UPDATE documents
        SET revision = ?, history_cursor = ?, snapshot_json = ?, updated_at = ?
        WHERE id = ?
      `).run(nextRevision, nextCursor, JSON.stringify(restored), now, documentId);
      return { revision: nextRevision, document: restored };
    })();
  }

  saveAsset(asset: StoredAsset): StoredAsset {
    this.database.prepare(`
      INSERT OR IGNORE INTO assets
        (id, sha256, mime_type, width, height, size, name, file_path, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      asset.id,
      asset.sha256,
      asset.mimeType,
      asset.width,
      asset.height,
      asset.size,
      asset.name,
      asset.filePath,
      new Date().toISOString(),
    );
    return this.getAssetBySha(asset.sha256) ?? asset;
  }

  listAssets(): StoredAsset[] {
    const rows = this.database.prepare(`
      SELECT id, sha256, mime_type, width, height, size, name, file_path
      FROM assets ORDER BY created_at DESC
    `).all() as Array<Record<string, unknown>>;
    return rows.map(mapAssetRow);
  }

  getAsset(id: string): StoredAsset {
    const row = this.database.prepare(`
      SELECT id, sha256, mime_type, width, height, size, name, file_path
      FROM assets WHERE id = ?
    `).get(id) as Record<string, unknown> | undefined;
    if (!row) throw new ApiError(404, 'NOT_FOUND', `Asset not found: ${id}`);
    return mapAssetRow(row);
  }

  getAssetBySha(sha256: string): StoredAsset | undefined {
    const row = this.database.prepare(`
      SELECT id, sha256, mime_type, width, height, size, name, file_path
      FROM assets WHERE sha256 = ?
    `).get(sha256) as Record<string, unknown> | undefined;
    return row ? mapAssetRow(row) : undefined;
  }
}

function mapAssetRow(row: Record<string, unknown>): StoredAsset {
  return {
    id: String(row.id),
    sha256: String(row.sha256),
    mimeType: String(row.mime_type) as StoredAsset['mimeType'],
    width: Number(row.width),
    height: Number(row.height),
    size: Number(row.size),
    name: String(row.name),
    filePath: String(row.file_path),
  };
}
