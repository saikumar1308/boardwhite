import type { FastifyInstance } from 'fastify';
import { CreateCommentSchema, UpdateCommentSchema } from '@mirro/shared';
import type { ApiRepository } from '../db/repository.js';
import type { SyncClient } from '../clients/syncClient.js';
import { makeAuthGuard, requireBoardPermission } from './guards.js';

function extractMentions(body: string): string[] {
  const matches = body.matchAll(/@([a-zA-Z0-9._-]+)/g);
  const found = new Set<string>();
  for (const m of matches) {
    if (m[1]) found.add(m[1].toLowerCase());
  }
  return Array.from(found);
}

export function registerCommentRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  syncClient: SyncClient,
  jwtSecret: string
): void {
  const requireAuth = makeAuthGuard(jwtSecret);

  app.get('/api/boards/:boardId/comments', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const comments = await repo.listComments(boardId);
    return reply.send({ comments });
  });

  app.post('/api/boards/:boardId/comments', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:comment');
    if (!ctx) return;
    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid comment payload', issues: parsed.error.issues });
    }
    const mentions = extractMentions(parsed.data.body);
    const comment = await repo.createComment({
      boardId,
      objectId: parsed.data.objectId ?? null,
      parentId: parsed.data.parentId ?? null,
      authorId: ctx.user.sub,
      authorName: ctx.user.displayName,
      body: parsed.data.body,
      mentions,
      source: 'user',
    });

    // Fan out persisted notifications for @mentions matching board members
    if (mentions.length > 0) {
      const members = await repo.listBoardMembers(boardId);
      for (const m of members) {
        if (m.userId === ctx.user.sub) continue;
        const handles = [
          m.displayName.toLowerCase().replace(/\s+/g, ''),
          m.displayName.toLowerCase().replace(/\s+/g, '.'),
          m.email.split('@')[0].toLowerCase(),
        ];
        if (mentions.some((tag) => handles.includes(tag) || m.displayName.toLowerCase().includes(tag))) {
          await repo.createNotification({
            userId: m.userId,
            boardId,
            commentId: comment.id,
            type: 'mention',
            payload: {
              authorName: ctx.user.displayName,
              excerpt: comment.body.slice(0, 140),
              objectId: comment.objectId,
            },
          });
        }
      }
    }

    await syncClient.broadcastEvent(boardId, {
      type: 'comment_created',
      boardId,
      data: { commentId: comment.id, objectId: comment.objectId },
      timestamp: Date.now(),
    }).catch(() => {});

    return reply.code(201).send({ comment });
  });

  app.patch('/api/boards/:boardId/comments/:commentId', async (req, reply) => {
    const { boardId, commentId } = req.params as { boardId: string; commentId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:comment');
    if (!ctx) return;
    const parsed = UpdateCommentSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid comment update' });
    const updated = await repo.updateComment(boardId, commentId, parsed.data);
    if (!updated) return reply.code(404).send({ error: 'Comment not found' });
    return reply.send({ comment: updated });
  });

  app.get('/api/notifications', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const data = await repo.listNotifications(user.sub);
    return reply.send(data);
  });

  app.post('/api/notifications/:id/read', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    await repo.markNotificationRead(user.sub, id);
    return reply.send({ ok: true });
  });

  app.post('/api/notifications/read-all', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    await repo.markAllNotificationsRead(user.sub);
    return reply.send({ ok: true });
  });
}
