import * as Y from 'yjs';
import { ORIGINS, type TransactionOrigin } from './origins.js';
import {
  DEFAULT_COLORS_BY_TYPE,
  type AiInverseOp,
  type BoardObject,
  type CreateObjectInput,
  type ObjectType,
  type PatchObjectInput,
} from './schemas.js';

export const OBJECTS_MAP = 'objects';
export const META_MAP = 'meta';
export const AI_JOBS_MAP = 'aiJobs';

export function createBoardDoc(_title?: string): Y.Doc {
  const doc = new Y.Doc();
  // Calling getMap only initializes local type references without creating
  // Yjs CRDT structs, so fresh clients never produce un-synced clock gaps
  // (clock 0/1) that would stall subsequent updates in pendingStructs.
  doc.getMap(OBJECTS_MAP);
  doc.getMap(META_MAP);
  doc.getMap(AI_JOBS_MAP);
  return doc;
}

export function getObjectsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>(OBJECTS_MAP);
}

export function getMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>(META_MAP);
}

export function getAiJobsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>(AI_JOBS_MAP);
}

/**
 * Creates a per-user Y.UndoManager strictly scoped to LOCAL_ORIGIN.
 * Remote teammate edits, REST API mutations, AI worker batches, and
 * version restores are NEVER added to the local user's undo/redo stack.
 */
export function createLocalUndoManager(doc: Y.Doc): Y.UndoManager {
  const objectsMap = getObjectsMap(doc);
  return new Y.UndoManager(objectsMap, {
    trackedOrigins: new Set([ORIGINS.LOCAL]),
    captureTimeout: 500,
  });
}

export function yMapToBoardObject(id: string, map: Y.Map<unknown>): BoardObject {
  const raw = map.toJSON() as Record<string, unknown>;
  const type = (typeof raw.type === 'string' ? raw.type : 'sticky') as ObjectType;
  const defaults = DEFAULT_COLORS_BY_TYPE[type] ?? DEFAULT_COLORS_BY_TYPE.sticky;
  return {
    id: typeof raw.id === 'string' ? raw.id : id,
    type,
    x: typeof raw.x === 'number' && Number.isFinite(raw.x) ? raw.x : 0,
    y: typeof raw.y === 'number' && Number.isFinite(raw.y) ? raw.y : 0,
    w: typeof raw.w === 'number' && Number.isFinite(raw.w) ? raw.w : 180,
    h: typeof raw.h === 'number' && Number.isFinite(raw.h) ? raw.h : 120,
    text: typeof raw.text === 'string' ? raw.text : '',
    color: typeof raw.color === 'string' ? raw.color : defaults.fill,
    strokeColor: typeof raw.strokeColor === 'string' ? raw.strokeColor : defaults.stroke,
    strokeWidth: typeof raw.strokeWidth === 'number' ? raw.strokeWidth : 2,
    fontSize: typeof raw.fontSize === 'number' ? raw.fontSize : 15,
    zIndex: typeof raw.zIndex === 'number' ? raw.zIndex : 0,
    rotation: typeof raw.rotation === 'number' ? raw.rotation : 0,
    locked: Boolean(raw.locked),
    parentId: raw.parentId === undefined ? null : (raw.parentId as string | null),
    fromId: raw.fromId === undefined ? null : (raw.fromId as string | null),
    toId: raw.toId === undefined ? null : (raw.toId as string | null),
    fromPoint:
      raw.fromPoint && typeof raw.fromPoint === 'object'
        ? (raw.fromPoint as { x: number; y: number })
        : null,
    toPoint:
      raw.toPoint && typeof raw.toPoint === 'object'
        ? (raw.toPoint as { x: number; y: number })
        : null,
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : undefined,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
  };
}

export function listBoardObjects(doc: Y.Doc): BoardObject[] {
  const map = getObjectsMap(doc);
  const result: BoardObject[] = [];
  map.forEach((value, key) => {
    if (value instanceof Y.Map) {
      result.push(yMapToBoardObject(key, value));
    }
  });
  result.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  return result;
}

export function getBoardObject(doc: Y.Doc, objectId: string): BoardObject | null {
  const map = getObjectsMap(doc);
  const obj = map.get(objectId);
  if (!(obj instanceof Y.Map)) return null;
  return yMapToBoardObject(objectId, obj);
}

export function addObjectToDoc(
  doc: Y.Doc,
  input: CreateObjectInput & { id: string },
  actorId: string,
  origin: TransactionOrigin = ORIGINS.LOCAL
): BoardObject {
  const now = Date.now();
  const defaults = DEFAULT_COLORS_BY_TYPE[input.type];
  let nextZ = input.zIndex;
  const objects = getObjectsMap(doc);
  if (nextZ === undefined) {
    nextZ = input.type === 'frame' ? -10 : objects.size;
  }

  let created!: BoardObject;
  doc.transact(() => {
    const objMap = new Y.Map<unknown>();
    const fields: Record<string, unknown> = {
      id: input.id,
      type: input.type,
      x: input.x,
      y: input.y,
      w: input.w,
      h: input.h,
      text: input.text ?? '',
      color: input.color ?? defaults.fill,
      strokeColor: input.strokeColor ?? defaults.stroke,
      strokeWidth: input.strokeWidth ?? (input.type === 'frame' ? 2 : 1.5),
      fontSize: input.fontSize ?? (input.type === 'frame' ? 14 : 15),
      zIndex: nextZ,
      rotation: input.rotation ?? 0,
      locked: input.locked ?? false,
      parentId: input.parentId ?? null,
      fromId: input.fromId ?? null,
      toId: input.toId ?? null,
      fromPoint: input.fromPoint ?? null,
      toPoint: input.toPoint ?? null,
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: now,
      updatedAt: now,
    };
    for (const [k, v] of Object.entries(fields)) {
      objMap.set(k, v);
    }
    objects.set(input.id, objMap);
    created = yMapToBoardObject(input.id, objMap);
  }, origin);
  return created;
}

/**
 * Property-level patch on an existing nested Y.Map.
 * Only keys present in `patch` are mutated so concurrent writes to disjoint
 * fields (e.g., REST updating `x` while WS edits `text`) merge cleanly.
 */
export function patchObjectInDoc(
  doc: Y.Doc,
  objectId: string,
  patch: PatchObjectInput,
  actorId: string,
  origin: TransactionOrigin = ORIGINS.LOCAL
): BoardObject | null {
  const objects = getObjectsMap(doc);
  const existing = objects.get(objectId);
  if (!(existing instanceof Y.Map)) {
    return null;
  }

  let updated: BoardObject | null = null;
  doc.transact(() => {
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        existing.set(k, v);
      }
    }
    existing.set('updatedBy', actorId);
    existing.set('updatedAt', Date.now());
    updated = yMapToBoardObject(objectId, existing);
  }, origin);

  return updated;
}

export function deleteObjectsFromDoc(
  doc: Y.Doc,
  objectIds: string[],
  origin: TransactionOrigin = ORIGINS.LOCAL
): number {
  const objects = getObjectsMap(doc);
  let deleted = 0;
  doc.transact(() => {
    for (const id of objectIds) {
      if (objects.has(id)) {
        objects.delete(id);
        deleted++;
      }
    }
  }, origin);
  return deleted;
}

/**
 * Computes a compensating Yjs restore transaction so connected peers converge
 * without resetting document clientIDs or rewriting CRDT history.
 */
export function applyCompensatingRestore(
  liveDoc: Y.Doc,
  targetState: Uint8Array,
  actorId: string,
  versionId: string
): { updatedCount: number; deletedCount: number; createdCount: number } {
  const targetDoc = new Y.Doc();
  Y.applyUpdate(targetDoc, targetState);

  const liveObjects = getObjectsMap(liveDoc);
  const targetObjects = getObjectsMap(targetDoc);

  let updatedCount = 0;
  let deletedCount = 0;
  let createdCount = 0;

  liveDoc.transact(() => {
    // Delete objects that did not exist in target snapshot
    const toDelete: string[] = [];
    liveObjects.forEach((_, key) => {
      if (!targetObjects.has(key)) {
        toDelete.push(key);
      }
    });
    for (const key of toDelete) {
      liveObjects.delete(key);
      deletedCount++;
    }

    // Create or patch objects from target snapshot
    targetObjects.forEach((targetMap, key) => {
      if (!(targetMap instanceof Y.Map)) return;
      const liveMap = liveObjects.get(key);
      const targetJson = targetMap.toJSON() as Record<string, unknown>;

      if (!(liveMap instanceof Y.Map)) {
        const cloned = new Y.Map<unknown>();
        for (const [f, v] of Object.entries(targetJson)) {
          cloned.set(f, v);
        }
        liveObjects.set(key, cloned);
        createdCount++;
      } else {
        let changed = false;
        // Remove keys absent in target
        const keysToRemove: string[] = [];
        liveMap.forEach((_, f) => {
          if (!(f in targetJson)) keysToRemove.push(f);
        });
        for (const f of keysToRemove) {
          liveMap.delete(f);
          changed = true;
        }
        // Set keys whose values differ
        for (const [f, v] of Object.entries(targetJson)) {
          const prev = liveMap.get(f);
          if (JSON.stringify(prev) !== JSON.stringify(v)) {
            liveMap.set(f, v);
            changed = true;
          }
        }
        if (changed) updatedCount++;
      }
    });

    const meta = getMetaMap(liveDoc);
    meta.set('lastRestore', {
      versionId,
      restoredBy: actorId,
      restoredAt: Date.now(),
    });
  }, ORIGINS.RESTORE);

  targetDoc.destroy();
  return { updatedCount, deletedCount, createdCount };
}

/**
 * Applies a batch of AI operations inside a single Yjs transaction tagged
 * with ORIGINS.AI_WORKER and returns deterministic inverse_ops for clean undo.
 */
export interface AiMutationBatch {
  creates?: Array<CreateObjectInput & { id: string }>;
  patches?: Array<{ id: string; fields: PatchObjectInput }>;
  metaUpdates?: Record<string, unknown>;
}

export function applyAiMutationBatch(
  doc: Y.Doc,
  batch: AiMutationBatch,
  actorId = 'ai-worker'
): AiInverseOp[] {
  const inverseOps: AiInverseOp[] = [];
  const objects = getObjectsMap(doc);
  const meta = getMetaMap(doc);
  const now = Date.now();

  doc.transact(() => {
    for (const item of batch.creates ?? []) {
      const defaults = DEFAULT_COLORS_BY_TYPE[item.type];
      const objMap = new Y.Map<unknown>();
      const fields: Record<string, unknown> = {
        id: item.id,
        type: item.type,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        text: item.text ?? '',
        color: item.color ?? defaults.fill,
        strokeColor: item.strokeColor ?? defaults.stroke,
        strokeWidth: item.strokeWidth ?? (item.type === 'frame' ? 2 : 1.5),
        fontSize: item.fontSize ?? (item.type === 'frame' ? 14 : 15),
        zIndex: item.zIndex ?? (item.type === 'frame' ? -10 : objects.size),
        rotation: item.rotation ?? 0,
        locked: item.locked ?? false,
        parentId: item.parentId ?? null,
        fromId: item.fromId ?? null,
        toId: item.toId ?? null,
        fromPoint: item.fromPoint ?? null,
        toPoint: item.toPoint ?? null,
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: now,
        updatedAt: now,
      };
      for (const [k, v] of Object.entries(fields)) {
        objMap.set(k, v);
      }
      objects.set(item.id, objMap);
      inverseOps.push({ kind: 'delete_object', objectId: item.id });
    }

    for (const patch of batch.patches ?? []) {
      const existing = objects.get(patch.id);
      if (!(existing instanceof Y.Map)) continue;
      const previousFields: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch.fields)) {
        if (v !== undefined) {
          previousFields[k] = existing.get(k);
          existing.set(k, v);
        }
      }
      existing.set('updatedBy', actorId);
      existing.set('updatedAt', now);
      inverseOps.push({
        kind: 'restore_object',
        objectId: patch.id,
        fields: previousFields,
      });
    }

    if (batch.metaUpdates) {
      for (const [k, v] of Object.entries(batch.metaUpdates)) {
        inverseOps.push({
          kind: 'restore_meta',
          key: k,
          value: meta.has(k) ? meta.get(k) : undefined,
        });
        meta.set(k, v);
      }
    }
  }, ORIGINS.AI_WORKER);

  return inverseOps;
}

export function applyAiInverseOps(doc: Y.Doc, inverseOps: AiInverseOp[]): void {
  const objects = getObjectsMap(doc);
  const meta = getMetaMap(doc);
  const now = Date.now();

  doc.transact(() => {
    for (const op of [...inverseOps].reverse()) {
      if (op.kind === 'delete_object') {
        objects.delete(op.objectId);
      } else if (op.kind === 'restore_object') {
        const existing = objects.get(op.objectId);
        if (existing instanceof Y.Map) {
          for (const [k, v] of Object.entries(op.fields)) {
            if (v === undefined) {
              existing.delete(k);
            } else {
              existing.set(k, v);
            }
          }
          existing.set('updatedAt', now);
        }
      } else if (op.kind === 'restore_meta') {
        if (op.value === undefined) {
          meta.delete(op.key);
        } else {
          meta.set(op.key, op.value);
        }
      }
    }
  }, ORIGINS.AI_UNDO);
}

export function upsertAiJobInDoc(
  doc: Y.Doc,
  job: {
    id: string;
    type: string;
    status: string;
    progress: number;
    message: string;
    prompt?: string;
    requestedBy?: string;
    createdObjectIds?: string[];
    parentFrameId?: string | null;
    summary?: unknown;
    error?: string | null;
    undone?: boolean;
    createdAt?: number;
    updatedAt?: number;
  },
  origin: TransactionOrigin = ORIGINS.AI_WORKER
): void {
  const jobs = getAiJobsMap(doc);
  const now = Date.now();
  doc.transact(() => {
    let map = jobs.get(job.id);
    if (!(map instanceof Y.Map)) {
      map = new Y.Map<unknown>();
      jobs.set(job.id, map);
    }
    map.set('id', job.id);
    map.set('type', job.type);
    map.set('status', job.status);
    map.set('progress', job.progress);
    map.set('message', job.message);
    if (job.prompt !== undefined) map.set('prompt', job.prompt);
    if (job.requestedBy !== undefined) map.set('requestedBy', job.requestedBy);
    if (job.createdObjectIds !== undefined) map.set('createdObjectIds', job.createdObjectIds);
    if (job.parentFrameId !== undefined) map.set('parentFrameId', job.parentFrameId);
    if (job.summary !== undefined) map.set('summary', job.summary);
    if (job.error !== undefined) map.set('error', job.error);
    if (job.undone !== undefined) map.set('undone', job.undone);
    if (!map.has('createdAt')) map.set('createdAt', job.createdAt ?? now);
    map.set('updatedAt', job.updatedAt ?? now);
  }, origin);
}

export function docsObjectsEqual(a: Y.Doc, b: Y.Doc): boolean {
  const objsA = listBoardObjects(a).map((o) => ({
    id: o.id,
    type: o.type,
    x: o.x,
    y: o.y,
    w: o.w,
    h: o.h,
    text: o.text,
    color: o.color,
    parentId: o.parentId,
    fromId: o.fromId,
    toId: o.toId,
  }));
  const objsB = listBoardObjects(b).map((o) => ({
    id: o.id,
    type: o.type,
    x: o.x,
    y: o.y,
    w: o.w,
    h: o.h,
    text: o.text,
    color: o.color,
    parentId: o.parentId,
    fromId: o.fromId,
    toId: o.toId,
  }));
  objsA.sort((x, y) => x.id.localeCompare(y.id));
  objsB.sort((x, y) => x.id.localeCompare(y.id));
  return JSON.stringify(objsA) === JSON.stringify(objsB);
}
