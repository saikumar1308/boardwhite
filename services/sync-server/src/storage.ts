import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import pg from 'pg';
import type { Role } from '@mirro/shared';
import type { SyncServerConfig } from './config.js';

export type SnapshotKind = 'auto' | 'manual' | 'compacted' | 'pre_restore' | 'restore';

export interface SnapshotRecord {
  id: string;
  boardId: string;
  seq: number;
  label: string;
  kind: SnapshotKind;
  storageKey: string;
  byteSize: number;
  objectCount: number;
  stateVector: Uint8Array;
  createdBy: string | null;
  createdAt: string;
}

export interface UpdateFrameRecord {
  id: string;
  boardId: string;
  seq: number;
  origin: string;
  actorId: string | null;
  updateBlob: Uint8Array;
  byteSize: number;
  compactedIntoSnapshotId: string | null;
  createdAt: string;
}

export interface SyncStorage {
  mode: 'postgres' | 'memory';
  resolveBoardRole(boardId: string, userId: string): Promise<Role | null>;
  getBoardTitle(boardId: string): Promise<string | null>;
  loadLatestSnapshot(boardId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null>;
  loadSnapshotById(boardId: string, snapshotId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null>;
  loadUncompactedFrames(boardId: string): Promise<UpdateFrameRecord[]>;
  appendUpdateFrame(input: {
    boardId: string;
    origin: string;
    actorId: string | null;
    updateBlob: Uint8Array;
    objectCount: number;
  }): Promise<UpdateFrameRecord>;
  saveSnapshot(input: {
    boardId: string;
    seq: number;
    label: string;
    kind: SnapshotKind;
    bytes: Uint8Array;
    stateVector: Uint8Array;
    objectCount: number;
    createdBy: string | null;
    markFramesCompactedUpToSeq?: number;
  }): Promise<SnapshotRecord>;
  listSnapshots(boardId: string): Promise<SnapshotRecord[]>;
  close(): Promise<void>;
}

/**
 * Shared blob storage driver supporting local filesystem and S3-compatible stores (MinIO/AWS S3).
 */
export class BlobStore {
  private s3: S3Client | null = null;
  private bucket: string;
  private fsDir: string;
  private driver: 'fs' | 's3';

  constructor(config: Pick<SyncServerConfig, 'storageDriver' | 'storageFsDir' | 's3Endpoint' | 's3Region' | 's3Bucket' | 's3AccessKey' | 's3SecretKey'>) {
    this.driver = config.storageDriver;
    this.fsDir = config.storageFsDir;
    this.bucket = config.s3Bucket ?? 'mirro-snapshots';
    if (this.driver === 's3') {
      this.s3 = new S3Client({
        endpoint: config.s3Endpoint,
        region: config.s3Region ?? 'us-east-1',
        forcePathStyle: true,
        credentials:
          config.s3AccessKey && config.s3SecretKey
            ? { accessKeyId: config.s3AccessKey, secretAccessKey: config.s3SecretKey }
            : undefined,
      });
    }
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.driver === 's3' && this.s3) {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: bytes,
          ContentType: 'application/octet-stream',
        })
      );
      return;
    }
    const target = join(this.fsDir, key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  async get(key: string): Promise<Uint8Array> {
    if (this.driver === 's3' && this.s3) {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const arr = await res.Body?.transformToByteArray();
      if (!arr) throw new Error(`Missing blob body for key ${key}`);
      return arr;
    }
    const buf = await readFile(join(this.fsDir, key));
    return new Uint8Array(buf);
  }
}

/**
 * In-memory storage backend used exclusively for local automated tests when Postgres is absent.
 */
export class InMemorySyncStorage implements SyncStorage {
  mode: 'memory' = 'memory';
  private snapshots = new Map<string, SnapshotRecord[]>();
  private blobs = new Map<string, Uint8Array>();
  private frames = new Map<string, UpdateFrameRecord[]>();
  private seqs = new Map<string, number>();
  private roles = new Map<string, Map<string, Role>>();
  private titles = new Map<string, string>();

  setBoardRole(boardId: string, userId: string, role: Role): void {
    if (!this.roles.has(boardId)) this.roles.set(boardId, new Map());
    this.roles.get(boardId)!.set(userId, role);
  }

  setBoardTitle(boardId: string, title: string): void {
    this.titles.set(boardId, title);
  }

  async resolveBoardRole(boardId: string, userId: string): Promise<Role | null> {
    return this.roles.get(boardId)?.get(userId) ?? null;
  }

  async getBoardTitle(boardId: string): Promise<string | null> {
    return this.titles.get(boardId) ?? null;
  }

  async loadLatestSnapshot(boardId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null> {
    const list = this.snapshots.get(boardId);
    if (!list || list.length === 0) return null;
    const latest = list[list.length - 1];
    const bytes = this.blobs.get(latest.storageKey);
    if (!bytes) return null;
    return { record: latest, bytes };
  }

  async loadSnapshotById(boardId: string, snapshotId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null> {
    const list = this.snapshots.get(boardId);
    const found = list?.find((s) => s.id === snapshotId);
    if (!found) return null;
    const bytes = this.blobs.get(found.storageKey);
    if (!bytes) return null;
    return { record: found, bytes };
  }

  async loadUncompactedFrames(boardId: string): Promise<UpdateFrameRecord[]> {
    return (this.frames.get(boardId) ?? []).filter((f) => !f.compactedIntoSnapshotId);
  }

  async appendUpdateFrame(input: {
    boardId: string;
    origin: string;
    actorId: string | null;
    updateBlob: Uint8Array;
    objectCount: number;
  }): Promise<UpdateFrameRecord> {
    const nextSeq = (this.seqs.get(input.boardId) ?? 0) + 1;
    this.seqs.set(input.boardId, nextSeq);
    const record: UpdateFrameRecord = {
      id: randomUUID(),
      boardId: input.boardId,
      seq: nextSeq,
      origin: input.origin,
      actorId: input.actorId,
      updateBlob: new Uint8Array(input.updateBlob),
      byteSize: input.updateBlob.byteLength,
      compactedIntoSnapshotId: null,
      createdAt: new Date().toISOString(),
    };
    if (!this.frames.has(input.boardId)) this.frames.set(input.boardId, []);
    this.frames.get(input.boardId)!.push(record);
    return record;
  }

  async saveSnapshot(input: {
    boardId: string;
    seq: number;
    label: string;
    kind: SnapshotKind;
    bytes: Uint8Array;
    stateVector: Uint8Array;
    objectCount: number;
    createdBy: string | null;
    markFramesCompactedUpToSeq?: number;
  }): Promise<SnapshotRecord> {
    const id = randomUUID();
    const storageKey = `boards/${input.boardId}/snapshots/${id}.ybin`;
    this.blobs.set(storageKey, new Uint8Array(input.bytes));
    const record: SnapshotRecord = {
      id,
      boardId: input.boardId,
      seq: input.seq,
      label: input.label,
      kind: input.kind,
      storageKey,
      byteSize: input.bytes.byteLength,
      objectCount: input.objectCount,
      stateVector: new Uint8Array(input.stateVector),
      createdBy: input.createdBy,
      createdAt: new Date().toISOString(),
    };
    if (!this.snapshots.has(input.boardId)) this.snapshots.set(input.boardId, []);
    this.snapshots.get(input.boardId)!.push(record);
    if (input.markFramesCompactedUpToSeq !== undefined) {
      for (const f of this.frames.get(input.boardId) ?? []) {
        if (!f.compactedIntoSnapshotId && f.seq <= input.markFramesCompactedUpToSeq) {
          f.compactedIntoSnapshotId = id;
        }
      }
    }
    return record;
  }

  async listSnapshots(boardId: string): Promise<SnapshotRecord[]> {
    return [...(this.snapshots.get(boardId) ?? [])].reverse();
  }

  async close(): Promise<void> {}
}

/**
 * Production PostgreSQL + BlobStore (FS or S3/MinIO) sync storage adapter.
 */
export class PostgresSyncStorage implements SyncStorage {
  mode: 'postgres' = 'postgres';
  private pool: pg.Pool;
  private blobs: BlobStore;

  constructor(databaseUrl: string, blobs: BlobStore) {
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 20 });
    this.blobs = blobs;
  }

  async resolveBoardRole(boardId: string, userId: string): Promise<Role | null> {
    const res = await this.pool.query<{ role: Role }>(
      `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2`,
      [boardId, userId]
    );
    return res.rows[0]?.role ?? null;
  }

  async getBoardTitle(boardId: string): Promise<string | null> {
    const res = await this.pool.query<{ title: string }>(
      `SELECT title FROM boards WHERE id = $1 AND deleted_at IS NULL`,
      [boardId]
    );
    return res.rows[0]?.title ?? null;
  }

  private rowToSnapshot(row: Record<string, unknown>): SnapshotRecord {
    return {
      id: String(row.id),
      boardId: String(row.board_id),
      seq: Number(row.seq),
      label: String(row.label),
      kind: String(row.kind) as SnapshotKind,
      storageKey: String(row.storage_key),
      byteSize: Number(row.byte_size),
      objectCount: Number(row.object_count),
      stateVector: new Uint8Array((row.state_vector as Buffer) ?? []),
      createdBy: row.created_by ? String(row.created_by) : null,
      createdAt: new Date(String(row.created_at)).toISOString(),
    };
  }

  async loadLatestSnapshot(boardId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null> {
    const res = await this.pool.query(
      `SELECT * FROM board_snapshots
       WHERE board_id = $1 AND kind IN ('compacted', 'auto', 'manual', 'restore')
       ORDER BY seq DESC, created_at DESC
       LIMIT 1`,
      [boardId]
    );
    if (!res.rows[0]) return null;
    const record = this.rowToSnapshot(res.rows[0]);
    const bytes = await this.blobs.get(record.storageKey);
    return { record, bytes };
  }

  async loadSnapshotById(boardId: string, snapshotId: string): Promise<{ record: SnapshotRecord; bytes: Uint8Array } | null> {
    const res = await this.pool.query(
      `SELECT * FROM board_snapshots WHERE board_id = $1 AND id = $2`,
      [boardId, snapshotId]
    );
    if (!res.rows[0]) return null;
    const record = this.rowToSnapshot(res.rows[0]);
    const bytes = await this.blobs.get(record.storageKey);
    return { record, bytes };
  }

  async loadUncompactedFrames(boardId: string): Promise<UpdateFrameRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM board_update_frames
       WHERE board_id = $1 AND compacted_into_snapshot_id IS NULL
       ORDER BY seq ASC`,
      [boardId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      boardId: String(r.board_id),
      seq: Number(r.seq),
      origin: String(r.origin),
      actorId: r.actor_id ? String(r.actor_id) : null,
      updateBlob: new Uint8Array(r.update_blob as Buffer),
      byteSize: Number(r.byte_size),
      compactedIntoSnapshotId: r.compacted_into_snapshot_id ? String(r.compacted_into_snapshot_id) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async appendUpdateFrame(input: {
    boardId: string;
    origin: string;
    actorId: string | null;
    updateBlob: Uint8Array;
    objectCount: number;
  }): Promise<UpdateFrameRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const boardRes = await client.query<{ current_seq: string }>(
        `UPDATE boards
         SET current_seq = current_seq + 1,
             object_count = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING current_seq`,
        [input.boardId, input.objectCount]
      );
      const seq = Number(boardRes.rows[0]?.current_seq ?? 1);
      const id = randomUUID();
      const buf = Buffer.from(input.updateBlob);
      const ins = await client.query(
        `INSERT INTO board_update_frames (id, board_id, seq, origin, actor_id, update_blob, byte_size)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [id, input.boardId, seq, input.origin, input.actorId, buf, buf.byteLength]
      );
      await client.query('COMMIT');
      const r = ins.rows[0];
      return {
        id: String(r.id),
        boardId: String(r.board_id),
        seq: Number(r.seq),
        origin: String(r.origin),
        actorId: r.actor_id ? String(r.actor_id) : null,
        updateBlob: new Uint8Array(r.update_blob as Buffer),
        byteSize: Number(r.byte_size),
        compactedIntoSnapshotId: null,
        createdAt: new Date(String(r.created_at)).toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async saveSnapshot(input: {
    boardId: string;
    seq: number;
    label: string;
    kind: SnapshotKind;
    bytes: Uint8Array;
    stateVector: Uint8Array;
    objectCount: number;
    createdBy: string | null;
    markFramesCompactedUpToSeq?: number;
  }): Promise<SnapshotRecord> {
    const id = randomUUID();
    const storageKey = `boards/${input.boardId}/snapshots/${id}.ybin`;
    await this.blobs.put(storageKey, input.bytes);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const ins = await client.query(
        `INSERT INTO board_snapshots
           (id, board_id, seq, label, kind, storage_key, byte_size, object_count, state_vector, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          id,
          input.boardId,
          input.seq,
          input.label,
          input.kind,
          storageKey,
          input.bytes.byteLength,
          input.objectCount,
          Buffer.from(input.stateVector),
          input.createdBy,
        ]
      );
      if (input.kind !== 'pre_restore') {
        await client.query(
          `UPDATE boards SET active_snapshot_id = $2, object_count = $3, updated_at = NOW() WHERE id = $1`,
          [input.boardId, id, input.objectCount]
        );
      }
      if (input.markFramesCompactedUpToSeq !== undefined) {
        await client.query(
          `UPDATE board_update_frames
           SET compacted_into_snapshot_id = $2
           WHERE board_id = $1 AND compacted_into_snapshot_id IS NULL AND seq <= $3`,
          [input.boardId, id, input.markFramesCompactedUpToSeq]
        );
      }
      await client.query('COMMIT');
      return this.rowToSnapshot(ins.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listSnapshots(boardId: string): Promise<SnapshotRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM board_snapshots WHERE board_id = $1 ORDER BY seq DESC, created_at DESC`,
      [boardId]
    );
    return res.rows.map((r) => this.rowToSnapshot(r));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
