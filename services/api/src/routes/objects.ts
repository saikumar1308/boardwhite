import type { FastifyInstance } from 'fastify';
import { CreateObjectInputSchema, PatchObjectInputSchema } from '@mirro/shared';
import type { ApiRepository } from '../db/repository.js';
import { SyncClientError, type SyncClient } from '../clients/syncClient.js';
import { requireBoardPermission } from './guards.js';

/**
 * Exact REST object endpoints bridged directly to sync-server's canonical Yjs Y.Doc.
 * REST writes NEVER bypass the CRDT.
 */
export function registerObjectRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  syncClient: SyncClient,
  jwtSecret: string
): void {
  app.get('/api/boards/:boardId/objects', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const objects = await syncClient.listObjects(boardId);
    return reply.send({ objects });
  });

  app.post('/api/boards/:boardId/objects', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    const parsed = CreateObjectInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid object payload', issues: parsed.error.issues });
    }
    const created = await syncClient.createObject(boardId, parsed.data, ctx.user.sub);
    return reply.code(201).send({ id: created.id });
  });

  app.patch('/api/boards/:boardId/objects/:id', async (req, reply) => {
    const { boardId, id } = req.params as { boardId: string; id: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    const parsed = PatchObjectInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid patch payload', issues: parsed.error.issues });
    }
    try {
      const updated = await syncClient.patchObject(boardId, id, parsed.data, ctx.user.sub);
      return reply.send({ id: updated.id, object: updated.object });
    } catch (err) {
      if (err instanceof SyncClientError) {
        return reply.code(err.status).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/boards/:boardId/objects/:id', async (req, reply) => {
    const { boardId, id } = req.params as { boardId: string; id: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    try {
      const deleted = await syncClient.deleteObject(boardId, id);
      return reply.send(deleted);
    } catch (err) {
      if (err instanceof SyncClientError) {
        return reply.code(err.status).send({ error: err.message });
      }
      throw err;
    }
  });
}
