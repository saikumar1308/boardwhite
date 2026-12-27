import type { FastifyInstance } from 'fastify';
import { CreateAiJobSchema, type AiInverseOp, type AiJobStatus } from '@mirro/shared';
import { checkInternalSecret } from '../auth.js';
import type { ApiRepository } from '../db/repository.js';
import type { SyncClient } from '../clients/syncClient.js';
import type { AiJobQueue } from '../clients/queue.js';
import { requireBoardPermission } from './guards.js';

export function registerAiRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  syncClient: SyncClient,
  queue: AiJobQueue,
  jwtSecret: string,
  internalSecret: string
): void {
  app.get('/api/boards/:boardId/ai/jobs', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const jobs = await repo.listAiJobs(boardId);
    return reply.send({ jobs });
  });

  app.post('/api/boards/:boardId/ai/jobs', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:run_ai');
    if (!ctx) return;
    const parsed = CreateAiJobSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid AI job payload', issues: parsed.error.issues });
    }

    const job = await repo.createAiJob({
      boardId,
      requestedBy: ctx.user.sub,
      type: parsed.data.type,
      input: {
        prompt: parsed.data.prompt ?? '',
        selectedObjectIds: parsed.data.selectedObjectIds ?? [],
        transcript: parsed.data.transcript ?? '',
      },
    });

    await syncClient.updateAiJobStatus(boardId, {
      id: job.id,
      type: job.type,
      status: 'queued',
      progress: 5,
      message: 'Queued for AI facilitator',
      prompt: parsed.data.prompt ?? parsed.data.transcript ?? '',
      requestedBy: ctx.user.displayName,
    }).catch(() => {});

    await queue.enqueue(job);
    return reply.code(202).send({ job });
  });

  // Bonus: voice-to-sticky-notes endpoint accepting transcript or audio metadata
  app.post('/api/boards/:boardId/ai/voice', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:run_ai');
    if (!ctx) return;
    const body = (req.body as { transcript?: string; audioNote?: string } | undefined) ?? {};
    const transcript = (body.transcript ?? '').trim();
    if (!transcript) {
      return reply.code(400).send({ error: 'transcript is required' });
    }

    const job = await repo.createAiJob({
      boardId,
      requestedBy: ctx.user.sub,
      type: 'voice',
      input: { transcript, audioNote: body.audioNote ?? null },
    });

    await syncClient.updateAiJobStatus(boardId, {
      id: job.id,
      type: job.type,
      status: 'queued',
      progress: 5,
      message: 'Queued voice-to-sticky conversion',
      prompt: transcript.slice(0, 120),
      requestedBy: ctx.user.displayName,
    }).catch(() => {});

    await queue.enqueue(job);
    return reply.code(202).send({ job });
  });

  // Cleanly reverts a specific AI job via persisted compensating inverse_ops
  app.post('/api/boards/:boardId/ai/jobs/:jobId/undo', async (req, reply) => {
    const { boardId, jobId } = req.params as { boardId: string; jobId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:run_ai');
    if (!ctx) return;
    const job = await repo.getAiJob(jobId);
    if (!job || job.boardId !== boardId) {
      return reply.code(404).send({ error: 'AI job not found' });
    }
    if (job.undoneAt) {
      return reply.code(409).send({ error: 'AI job already undone' });
    }
    if (!job.inverseOps || job.inverseOps.length === 0) {
      return reply.code(400).send({ error: 'AI job has no undoable canvas mutations' });
    }
    await syncClient.aiUndo(boardId, jobId, job.inverseOps);
    const updated = await repo.updateAiJob(jobId, {
      undoneAt: new Date().toISOString(),
      undoneBy: ctx.user.sub,
      message: 'Undone by user',
    });
    return reply.send({ undone: true, job: updated });
  });

  // Internal callbacks from services/ai-worker
  app.patch('/internal/ai/jobs/:jobId', async (req, reply) => {
    if (!checkInternalSecret(req.headers['x-internal-secret'], internalSecret)) {
      return reply.code(401).send({ error: 'Unauthorized internal request' });
    }
    const { jobId } = req.params as { jobId: string };
    const body = req.body as {
      status?: AiJobStatus;
      progress?: number;
      message?: string;
      result?: Record<string, unknown> | null;
      inverseOps?: AiInverseOp[] | null;
      error?: string | null;
    };
    const updated = await repo.updateAiJob(jobId, body);
    if (!updated) return reply.code(404).send({ error: 'AI job not found' });
    return reply.send({ job: updated });
  });

  app.post('/internal/ai/boards/:boardId/comments', async (req, reply) => {
    if (!checkInternalSecret(req.headers['x-internal-secret'], internalSecret)) {
      return reply.code(401).send({ error: 'Unauthorized internal request' });
    }
    const { boardId } = req.params as { boardId: string };
    const body = req.body as {
      objectId: string | null;
      body: string;
      notifyUserId?: string;
    };
    const comment = await repo.createComment({
      boardId,
      objectId: body.objectId ?? null,
      parentId: null,
      authorId: null,
      authorName: 'Mirro AI Facilitator',
      body: body.body,
      mentions: [],
      source: 'ai-critique',
    });

    if (body.notifyUserId) {
      await repo.createNotification({
        userId: body.notifyUserId,
        boardId,
        commentId: comment.id,
        type: 'ai_critique',
        payload: {
          authorName: 'Mirro AI Facilitator',
          excerpt: body.body.slice(0, 140),
          objectId: body.objectId,
        },
      });
    }

    await syncClient.broadcastEvent(boardId, {
      type: 'comment_created',
      boardId,
      data: { commentId: comment.id, source: 'ai-critique', objectId: comment.objectId },
      timestamp: Date.now(),
    }).catch(() => {});

    return reply.code(201).send({ comment });
  });
}
