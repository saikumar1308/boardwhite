import type { FastifyInstance } from 'fastify';
import { LoginSchema, RegisterSchema, pickAvatarColor } from '@mirro/shared';
import { hashPassword, signJwt, verifyPassword } from '../auth.js';
import type { ApiRepository } from '../db/repository.js';
import { makeAuthGuard } from './guards.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  repo: ApiRepository,
  jwtSecret: string
): void {
  const requireAuth = makeAuthGuard(jwtSecret);

  app.post('/api/auth/register', async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', issues: parsed.error.issues });
    }
    try {
      const user = await repo.createUser({
        email: parsed.data.email,
        passwordHash: hashPassword(parsed.data.password),
        displayName: parsed.data.displayName,
        avatarColor: pickAvatarColor(parsed.data.email),
      });

      const slug = `${parsed.data.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${user.id.slice(0, 6)}`;
      const workspace = await repo.createWorkspace({
        name: `${parsed.data.displayName}'s Workspace`,
        slug,
        ownerId: user.id,
      });

      const token = signJwt(
        {
          sub: user.id,
          email: user.email,
          displayName: user.displayName,
          avatarColor: user.avatarColor,
        },
        jwtSecret
      );

      return reply.code(201).send({
        token,
        user: {
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          avatarColor: user.avatarColor,
        },
        workspace,
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return reply.code(409).send({ error: 'Email already registered' });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid credentials payload' });
    }
    const user = await repo.findUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    const token = signJwt(
      {
        sub: user.id,
        email: user.email,
        displayName: user.displayName,
        avatarColor: user.avatarColor,
      },
      jwtSecret
    );
    return reply.send({
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        avatarColor: user.avatarColor,
      },
    });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const user = await repo.findUserById(auth.sub);
    if (!user) return reply.code(404).send({ error: 'User not found' });
    return reply.send({
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        avatarColor: user.avatarColor,
      },
    });
  });
}
