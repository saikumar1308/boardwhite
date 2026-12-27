import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import {
  CreateObjectInputSchema,
  ORIGINS,
  PatchObjectInputSchema,
  addObjectToDoc,
  applyAiInverseOps,
  applyAiMutationBatch,
  deleteObjectsFromDoc,
  getObjectsMap,
  listBoardObjects,
  patchObjectInDoc,
  upsertAiJobInDoc,
  type AiInverseOp,
  type AiMutationBatch,
  type ServerEventPayload,
} from '@mirro/shared';
import { checkInternalSecret } from './auth.js';
import type { RoomManager } from './room.js';
import type { SnapshotKind, SyncStorage } from './storage.js';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export async function handleInternalRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  rooms: RoomManager,
  storage: SyncStorage,
  internalSecret: string
): Promise<boolean> {
  if (!url.pathname.startsWith('/internal/')) return false;

  if (!checkInternalSecret(req.headers['x-internal-secret'], internalSecret)) {
    sendJson(res, 401, { error: 'Unauthorized internal request' });
    return true;
  }

  const method = req.method ?? 'GET';

  // /internal/boards/:boardId/objects/:objectId?
  const objMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/objects(?:\/([^/]+))?$/);
  if (objMatch) {
    const boardId = decodeURIComponent(objMatch[1]);
    const objectId = objMatch[2] ? decodeURIComponent(objMatch[2]) : undefined;
    const room = await rooms.getOrCreate(boardId);

    if (method === 'GET' && !objectId) {
      sendJson(res, 200, { objects: listBoardObjects(room.doc) });
      return true;
    }

    if (method === 'POST' && !objectId) {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const parsed = CreateObjectInputSchema.safeParse(body);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Invalid object payload', issues: parsed.error.issues });
        return true;
      }
      const actorId = typeof body.actorId === 'string' ? body.actorId : 'rest-api';
      const id = parsed.data.id ?? randomUUID();
      const created = addObjectToDoc(room.doc, { ...parsed.data, id }, actorId, ORIGINS.REST_API);
      await room.flushPersistence();
      sendJson(res, 201, { id: created.id, object: created });
      return true;
    }

    if (method === 'PATCH' && objectId) {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const parsed = PatchObjectInputSchema.safeParse(body);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Invalid patch payload', issues: parsed.error.issues });
        return true;
      }
      const actorId = typeof body.actorId === 'string' ? body.actorId : 'rest-api';
      const updated = patchObjectInDoc(room.doc, objectId, parsed.data, actorId, ORIGINS.REST_API);
      if (!updated) {
        sendJson(res, 404, { error: 'Object not found' });
        return true;
      }
      await room.flushPersistence();
      sendJson(res, 200, { id: updated.id, object: updated });
      return true;
    }

    if (method === 'DELETE' && objectId) {
      const deleted = deleteObjectsFromDoc(room.doc, [objectId], ORIGINS.REST_API);
      if (deleted === 0) {
        sendJson(res, 404, { error: 'Object not found' });
        return true;
      }
      await room.flushPersistence();
      sendJson(res, 200, { deleted: true, id: objectId });
      return true;
    }
  }

  // GET /internal/boards/:boardId/snapshot.bin
  const snapBinMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/snapshot\.bin$/);
  if (snapBinMatch && method === 'GET') {
    const boardId = decodeURIComponent(snapBinMatch[1]);
    const room = await rooms.getOrCreate(boardId);
    const bytes = Y.encodeStateAsUpdate(room.doc);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': bytes.byteLength,
      'X-Object-Count': String(getObjectsMap(room.doc).size),
      'Cache-Control': 'no-store',
    });
    res.end(bytes);
    return true;
  }

  // POST /internal/boards/:boardId/seed
  const seedMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/seed$/);
  if (seedMatch && method === 'POST') {
    const boardId = decodeURIComponent(seedMatch[1]);
    const body = (await readJsonBody(req)) as {
      objects: Array<Record<string, unknown>>;
      actorId?: string;
      compact?: boolean;
      label?: string;
    };
    const room = await rooms.getOrCreate(boardId);
    const actorId = body.actorId ?? 'seed';
    const items = body.objects ?? [];
    room.doc.transact(() => {
      const objects = getObjectsMap(room.doc);
      const now = Date.now();
      for (const raw of items) {
        const parsed = CreateObjectInputSchema.safeParse(raw);
        if (!parsed.success) continue;
        const id = parsed.data.id ?? randomUUID();
        const objMap = new Y.Map<unknown>();
        const fields: Record<string, unknown> = {
          ...parsed.data,
          id,
          createdBy: actorId,
          updatedBy: actorId,
          createdAt: now,
          updatedAt: now,
        };
        for (const [k, v] of Object.entries(fields)) {
          if (v !== undefined) objMap.set(k, v);
        }
        objects.set(id, objMap);
      }
    }, ORIGINS.REST_API);
    await room.flushPersistence();
    let snapshot = null;
    if (body.compact) {
      snapshot = await room.compact(body.label ?? `Seeded ${items.length} objects`, 'compacted', actorId);
    }
    sendJson(res, 200, { count: getObjectsMap(room.doc).size, snapshot });
    return true;
  }

  // POST /internal/boards/:boardId/compact
  const compactMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/compact$/);
  if (compactMatch && method === 'POST') {
    const boardId = decodeURIComponent(compactMatch[1]);
    const body = (await readJsonBody(req)) as { label?: string; kind?: SnapshotKind; actorId?: string };
    const room = await rooms.getOrCreate(boardId);
    const snap = await room.compact(body.label ?? 'Manual snapshot', body.kind ?? 'manual', body.actorId ?? null);
    sendJson(res, 200, {
      snapshot: {
        ...snap,
        stateVector: undefined,
      },
    });
    return true;
  }

  // GET /internal/boards/:boardId/versions
  const versionsMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/versions$/);
  if (versionsMatch && method === 'GET') {
    const boardId = decodeURIComponent(versionsMatch[1]);
    const list = await storage.listSnapshots(boardId);
    sendJson(res, 200, {
      versions: list.map(({ stateVector: _sv, ...rest }) => rest),
    });
    return true;
  }

  // POST /internal/boards/:boardId/restore
  const restoreMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/restore$/);
  if (restoreMatch && method === 'POST') {
    const boardId = decodeURIComponent(restoreMatch[1]);
    const body = (await readJsonBody(req)) as { versionId: string; actorId?: string };
    const room = await rooms.getOrCreate(boardId);
    try {
      const result = await room.restoreVersion(body.versionId, body.actorId ?? 'system');
      sendJson(res, 200, {
        snapshot: { ...result.snapshot, stateVector: undefined },
        preRestoreSnapshot: { ...result.preRestoreSnapshot, stateVector: undefined },
        diff: result.diff,
      });
    } catch (err) {
      sendJson(res, 404, { error: (err as Error).message });
    }
    return true;
  }

  // POST /internal/boards/:boardId/ai-apply
  const aiApplyMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/ai-apply$/);
  if (aiApplyMatch && method === 'POST') {
    const boardId = decodeURIComponent(aiApplyMatch[1]);
    const body = (await readJsonBody(req)) as { batch: AiMutationBatch; actorId?: string };
    const room = await rooms.getOrCreate(boardId);
    const inverseOps = applyAiMutationBatch(room.doc, body.batch, body.actorId ?? 'ai-worker');
    await room.flushPersistence();
    sendJson(res, 200, { inverseOps, objectCount: getObjectsMap(room.doc).size });
    return true;
  }

  // POST /internal/boards/:boardId/ai-undo
  const aiUndoMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/ai-undo$/);
  if (aiUndoMatch && method === 'POST') {
    const boardId = decodeURIComponent(aiUndoMatch[1]);
    const body = (await readJsonBody(req)) as { inverseOps: AiInverseOp[]; jobId?: string };
    const room = await rooms.getOrCreate(boardId);
    applyAiInverseOps(room.doc, body.inverseOps);
    if (body.jobId) {
      upsertAiJobInDoc(
        room.doc,
        {
          id: body.jobId,
          type: 'undo',
          status: 'completed',
          progress: 100,
          message: 'AI changes undone',
          undone: true,
        },
        ORIGINS.AI_UNDO
      );
    }
    await room.flushPersistence();
    sendJson(res, 200, { undone: true, objectCount: getObjectsMap(room.doc).size });
    return true;
  }

  // POST /internal/boards/:boardId/ai-job-status
  const aiJobStatusMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/ai-job-status$/);
  if (aiJobStatusMatch && method === 'POST') {
    const boardId = decodeURIComponent(aiJobStatusMatch[1]);
    const body = (await readJsonBody(req)) as Parameters<typeof upsertAiJobInDoc>[1];
    const room = await rooms.getOrCreate(boardId);
    upsertAiJobInDoc(room.doc, body, ORIGINS.AI_WORKER);
    await room.flushPersistence();
    await room.broadcastEvent({
      type: 'ai_job_updated',
      boardId,
      data: body as Record<string, unknown>,
      timestamp: Date.now(),
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  // POST /internal/boards/:boardId/event
  const eventMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/event$/);
  if (eventMatch && method === 'POST') {
    const boardId = decodeURIComponent(eventMatch[1]);
    const body = (await readJsonBody(req)) as ServerEventPayload;
    const room = await rooms.getOrCreate(boardId);
    await room.broadcastEvent(body);
    sendJson(res, 200, { ok: true });
    return true;
  }

  sendJson(res, 404, { error: 'Internal endpoint not found' });
  return true;
}
