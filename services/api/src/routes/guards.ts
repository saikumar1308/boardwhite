import type { FastifyReply, FastifyRequest } from 'fastify';
import { hasPermission, type Permission, type Role } from '@mirro/shared';
import { verifyJwt, type AuthTokenPayload } from '../auth.js';
import type { ApiRepository } from '../db/repository.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthTokenPayload;
  }
}

export function extractBearer(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

export function makeAuthGuard(jwtSecret: string) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<AuthTokenPayload | null> {
    const token = extractBearer(req);
    if (!token) {
      await reply.code(401).send({ error: 'Missing Authorization Bearer token' });
      return null;
    }
    const payload = verifyJwt(token, jwtSecret);
    if (!payload) {
      await reply.code(401).send({ error: 'Invalid or expired token' });
      return null;
    }
    req.authUser = payload;
    return payload;
  };
}

export async function resolveBoardRole(
  repo: ApiRepository,
  boardId: string,
  user: AuthTokenPayload
): Promise<Role | null> {
  const embedded = user.boardRoles?.[boardId];
  if (embedded) return embedded;
  return repo.getBoardRole(boardId, user.sub);
}

export async function requireBoardPermission(
  req: FastifyRequest,
  reply: FastifyReply,
  jwtSecret: string,
  repo: ApiRepository,
  boardId: string,
  permission: Permission
): Promise<{ user: AuthTokenPayload; role: Role } | null> {
  const requireAuth = makeAuthGuard(jwtSecret);
  const user = await requireAuth(req, reply);
  if (!user) return null;

  const board = await repo.getBoard(boardId);
  if (!board) {
    await reply.code(404).send({ error: 'Board not found' });
    return null;
  }

  const role = await resolveBoardRole(repo, boardId, user);
  if (!role || !hasPermission(role, permission)) {
    await reply.code(403).send({ error: `Forbidden: requires ${permission}` });
    return null;
  }
  return { user, role };
}
