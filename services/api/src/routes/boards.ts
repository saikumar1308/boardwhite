import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  CreateBoardSchema,
  CreateShareLinkSchema,
  CreateWorkspaceSchema,
  RoleSchema,
  UpdateBoardSchema,
  buildTemplateObjects,
  generateBenchmarkObjects,
  type TemplateKey,
} from '@mirro/shared';
import { generateShareToken, hashShareToken } from '../auth.js';
import type { ApiRepository } from '../db/repository.js';
import type { SyncClient } from '../clients/syncClient.js';
import { makeAuthGuard, requireBoardPermission } from './guards.js';

export function registerWorkspaceAndBoardRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  syncClient: SyncClient,
  jwtSecret: string
): void {
  const requireAuth = makeAuthGuard(jwtSecret);

  app.get('/api/workspaces', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const workspaces = await repo.listWorkspacesForUser(user.sub);
    return reply.send({ workspaces });
  });

  app.post('/api/workspaces', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const parsed = CreateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid workspace name' });
    const slug = `${parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 6)}`;
    const workspace = await repo.createWorkspace({ name: parsed.data.name, slug, ownerId: user.sub });
    return reply.code(201).send({ workspace });
  });

  app.get('/api/workspaces/:workspaceId/boards', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { workspaceId } = req.params as { workspaceId: string };
    const boards = await repo.listBoardsForWorkspace(workspaceId, user.sub);
    return reply.send({ boards });
  });

  app.post('/api/workspaces/:workspaceId/boards', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { workspaceId } = req.params as { workspaceId: string };
    const parsed = CreateBoardSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid board payload' });

    const board = await repo.createBoard({
      workspaceId,
      title: parsed.data.title,
      createdBy: user.sub,
      templateKey: parsed.data.templateKey ?? null,
    });

    if (parsed.data.templateKey) {
      const items = buildTemplateObjects(parsed.data.templateKey, () => randomUUID());
      await syncClient.seedObjects(board.id, items, user.sub, {
        compact: true,
        label: `Template: ${parsed.data.templateKey}`,
      });
    }

    await repo.writeAuditLog({
      boardId: board.id,
      workspaceId,
      actorId: user.sub,
      action: 'board.create',
      resourceType: 'board',
      resourceId: board.id,
    });

    return reply.code(201).send({ board: { ...board, role: 'owner' } });
  });

  app.get('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const board = await repo.getBoard(boardId);
    const members = await repo.listBoardMembers(boardId);
    return reply.send({ board: { ...board, role: ctx.role }, members });
  });

  app.patch('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    const parsed = UpdateBoardSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid board update' });
    const updated = await repo.updateBoard(boardId, parsed.data);
    return reply.send({ board: updated });
  });

  app.delete('/api/boards/:boardId', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:delete');
    if (!ctx) return;
    await repo.deleteBoard(boardId);
    return reply.send({ deleted: true });
  });

  app.post('/api/boards/:boardId/templates/:templateKey', async (req, reply) => {
    const { boardId, templateKey } = req.params as { boardId: string; templateKey: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    if (templateKey !== 'retro' && templateKey !== 'user-journey') {
      return reply.code(400).send({ error: 'Unknown template key' });
    }
    const items = buildTemplateObjects(templateKey as TemplateKey, () => randomUUID());
    const result = await syncClient.seedObjects(boardId, items, ctx.user.sub, {
      compact: true,
      label: `Applied template: ${templateKey}`,
    });
    return reply.send({ applied: true, templateKey, objectCount: result.count });
  });

  // Convenience endpoint to seed 2,000 benchmark objects for load testing
  app.post('/api/boards/:boardId/seed-benchmark', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:write_objects');
    if (!ctx) return;
    const body = (req.body as { count?: number } | undefined) ?? {};
    const count = Math.min(Math.max(Number(body.count ?? 2000), 10), 5000);
    const items = generateBenchmarkObjects(count);
    const result = await syncClient.seedObjects(boardId, items, ctx.user.sub, {
      compact: true,
      label: `Benchmark seed (${count} objects)`,
    });
    return reply.send({ seeded: count, objectCount: result.count });
  });

  // Members management
  app.get('/api/boards/:boardId/members', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const members = await repo.listBoardMembers(boardId);
    return reply.send({ members });
  });

  app.post('/api/boards/:boardId/members', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:manage_members');
    if (!ctx) return;
    const body = req.body as { email?: string; role?: string };
    const roleParsed = RoleSchema.safeParse(body.role);
    if (!body.email || !roleParsed.success) {
      return reply.code(400).send({ error: 'email and valid role required' });
    }
    const target = await repo.findUserByEmail(body.email);
    if (!target) return reply.code(404).send({ error: 'User not found' });
    await repo.setBoardMember(boardId, target.id, roleParsed.data);
    return reply.code(201).send({ ok: true, userId: target.id, role: roleParsed.data });
  });

  // Share links
  app.get('/api/boards/:boardId/share-links', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:manage_shares');
    if (!ctx) return;
    const links = await repo.listShareLinks(boardId);
    return reply.send({ links: links.map(({ tokenHash: _th, ...rest }) => rest) });
  });

  app.post('/api/boards/:boardId/share-links', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:manage_shares');
    if (!ctx) return;
    const parsed = CreateShareLinkSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid share link payload' });
    const { raw, hash } = generateShareToken();
    const expiresAt = parsed.data.expiresInHours
      ? new Date(Date.now() + parsed.data.expiresInHours * 3600 * 1000).toISOString()
      : null;
    const link = await repo.createShareLink({
      boardId,
      tokenHash: hash,
      role: parsed.data.role,
      createdBy: ctx.user.sub,
      expiresAt,
    });
    return reply.code(201).send({
      link: {
        id: link.id,
        boardId: link.boardId,
        role: link.role,
        expiresAt: link.expiresAt,
        createdAt: link.createdAt,
        token: raw,
      },
    });
  });

  app.delete('/api/boards/:boardId/share-links/:linkId', async (req, reply) => {
    const { boardId, linkId } = req.params as { boardId: string; linkId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:manage_shares');
    if (!ctx) return;
    await repo.revokeShareLink(boardId, linkId);
    return reply.send({ revoked: true });
  });

  app.post('/api/share/:token/join', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { token } = req.params as { token: string };
    const link = await repo.findShareLinkByHash(hashShareToken(token));
    if (!link) return reply.code(404).send({ error: 'Share link not found or revoked' });
    if (link.expiresAt && new Date(link.expiresAt).getTime() < Date.now()) {
      return reply.code(410).send({ error: 'Share link expired' });
    }
    await repo.setBoardMember(link.boardId, user.sub, link.role);
    return reply.send({ boardId: link.boardId, role: link.role });
  });

  // Binary snapshot download for sub-2s 2,000-object load
  app.get('/api/boards/:boardId/snapshot.bin', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const { bytes, objectCount } = await syncClient.getSnapshotBinary(boardId);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header('X-Object-Count', objectCount)
      .header('Cache-Control', 'no-store')
      .send(bytes);
  });

  // Version history, manual snapshots, compaction, compensating restore
  app.get('/api/boards/:boardId/versions', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:read');
    if (!ctx) return;
    const result = await syncClient.listVersions(boardId);
    return reply.send(result);
  });

  app.post('/api/boards/:boardId/snapshots', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:compact');
    if (!ctx) return;
    const body = (req.body as { label?: string } | undefined) ?? {};
    const result = await syncClient.compact(boardId, body.label ?? 'Manual checkpoint', ctx.user.sub, 'manual');
    return reply.code(201).send(result);
  });

  app.post('/api/boards/:boardId/snapshots/compact', async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:compact');
    if (!ctx) return;
    const result = await syncClient.compact(boardId, 'Manual compaction', ctx.user.sub, 'compacted');
    return reply.send(result);
  });

  app.post('/api/boards/:boardId/versions/:versionId/restore', async (req, reply) => {
    const { boardId, versionId } = req.params as { boardId: string; versionId: string };
    const ctx = await requireBoardPermission(req, reply, jwtSecret, repo, boardId, 'board:restore');
    if (!ctx) return;
    const result = await syncClient.restoreVersion(boardId, versionId, ctx.user.sub);
    await repo.writeAuditLog({
      boardId,
      actorId: ctx.user.sub,
      action: 'board.restore',
      resourceType: 'snapshot',
      resourceId: versionId,
      metadata: result.diff,
    });
    return reply.send(result);
  });
}
