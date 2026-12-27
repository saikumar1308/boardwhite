import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { pickAvatarColor, type EvalSessionResponse, type Role } from '@mirro/shared';
import { hashPassword, signJwt } from '../auth.js';
import type { ApiRepository } from '../db/repository.js';

/**
 * Evaluation test hooks strictly gated behind ENABLE_EVAL_HOOKS=true.
 * Returns 404 when disabled (the production default).
 */
export function registerEvalRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  jwtSecret: string,
  enableEvalHooks: boolean
): void {
  app.post('/api/eval/session', async (_req, reply) => {
    if (!enableEvalHooks) {
      return reply.code(404).send({ error: 'Not found' });
    }

    const suffix = randomUUID().slice(0, 8);
    const roles: Role[] = ['owner', 'editor', 'commenter', 'viewer'];
    const usersByRole = {} as Record<Role, { id: string; email: string; displayName: string; avatarColor: string }>;

    for (const role of roles) {
      const email = `eval-${role}-${suffix}@mirro.local`;
      const displayName = `Eval ${role[0].toUpperCase()}${role.slice(1)}`;
      const user = await repo.createUser({
        email,
        passwordHash: hashPassword(randomUUID()),
        displayName,
        avatarColor: pickAvatarColor(role),
      });
      usersByRole[role] = user;
    }

    const workspace = await repo.createWorkspace({
      name: `Eval Workspace ${suffix}`,
      slug: `eval-ws-${suffix}`,
      ownerId: usersByRole.owner.id,
    });

    const board = await repo.createBoard({
      workspaceId: workspace.id,
      title: `Eval Board ${suffix}`,
      createdBy: usersByRole.owner.id,
      isEval: true,
    });

    for (const role of roles) {
      await repo.setBoardMember(board.id, usersByRole[role].id, role);
    }

    const makeToken = (role: Role) => {
      const u = usersByRole[role];
      return signJwt(
        {
          sub: u.id,
          email: u.email,
          displayName: u.displayName,
          avatarColor: u.avatarColor,
          boardRoles: { [board.id]: role },
        },
        jwtSecret
      );
    };

    const response: EvalSessionResponse = {
      board_id: board.id,
      owner_token: makeToken('owner'),
      editor_token: makeToken('editor'),
      commenter_token: makeToken('commenter'),
      viewer_token: makeToken('viewer'),
    };

    return reply.code(201).send(response);
  });
}
