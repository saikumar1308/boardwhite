import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { AiInverseOp, AiJobRecord, AiJobStatus, AiJobType, Role } from '@mirro/shared';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  avatarColor: string;
  createdAt: string;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  role?: Role;
  createdAt: string;
}

export interface BoardRecord {
  id: string;
  workspaceId: string;
  title: string;
  createdBy: string;
  isEval: boolean;
  templateKey: string | null;
  objectCount: number;
  role?: Role;
  createdAt: string;
  updatedAt: string;
}

export interface BoardMemberRecord {
  userId: string;
  email: string;
  displayName: string;
  avatarColor: string;
  role: Role;
}

export interface ShareLinkRecord {
  id: string;
  boardId: string;
  tokenHash: string;
  role: Exclude<Role, 'owner'>;
  createdBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CommentRecord {
  id: string;
  boardId: string;
  objectId: string | null;
  parentId: string | null;
  authorId: string | null;
  authorName: string;
  body: string;
  mentions: string[];
  source: 'user' | 'ai-critique';
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  boardId: string;
  commentId: string | null;
  type: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface ApiRepository {
  mode: 'postgres' | 'memory';
  migrate(): Promise<void>;
  createUser(input: { email: string; passwordHash: string; displayName: string; avatarColor: string }): Promise<UserRecord>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceRecord>;
  listWorkspacesForUser(userId: string): Promise<WorkspaceRecord[]>;
  addWorkspaceMember(workspaceId: string, userId: string, role: Role): Promise<void>;
  createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
    templateKey?: string | null;
  }): Promise<BoardRecord>;
  getBoard(boardId: string): Promise<BoardRecord | null>;
  listBoardsForWorkspace(workspaceId: string, userId: string): Promise<BoardRecord[]>;
  updateBoard(boardId: string, fields: { title?: string }): Promise<BoardRecord | null>;
  deleteBoard(boardId: string): Promise<void>;
  setBoardMember(boardId: string, userId: string, role: Role): Promise<void>;
  getBoardRole(boardId: string, userId: string): Promise<Role | null>;
  listBoardMembers(boardId: string): Promise<BoardMemberRecord[]>;
  createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    createdBy: string;
    expiresAt: string | null;
  }): Promise<ShareLinkRecord>;
  listShareLinks(boardId: string): Promise<ShareLinkRecord[]>;
  findShareLinkByHash(tokenHash: string): Promise<ShareLinkRecord | null>;
  revokeShareLink(boardId: string, linkId: string): Promise<void>;
  createComment(input: {
    boardId: string;
    objectId: string | null;
    parentId: string | null;
    authorId: string | null;
    authorName: string;
    body: string;
    mentions: string[];
    source: 'user' | 'ai-critique';
  }): Promise<CommentRecord>;
  listComments(boardId: string): Promise<CommentRecord[]>;
  updateComment(
    boardId: string,
    commentId: string,
    fields: { body?: string; resolved?: boolean }
  ): Promise<CommentRecord | null>;
  createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationRecord>;
  listNotifications(userId: string): Promise<{ notifications: NotificationRecord[]; unreadCount: number }>;
  markNotificationRead(userId: string, notificationId: string): Promise<void>;
  markAllNotificationsRead(userId: string): Promise<void>;
  createAiJob(input: {
    boardId: string;
    requestedBy: string;
    type: AiJobType;
    input: Record<string, unknown>;
  }): Promise<AiJobRecord>;
  getAiJob(jobId: string): Promise<AiJobRecord | null>;
  listAiJobs(boardId: string): Promise<AiJobRecord[]>;
  updateAiJob(
    jobId: string,
    fields: {
      status?: AiJobStatus;
      progress?: number;
      message?: string;
      result?: Record<string, unknown> | null;
      inverseOps?: AiInverseOp[] | null;
      error?: string | null;
      undoneAt?: string | null;
      undoneBy?: string | null;
    }
  ): Promise<AiJobRecord | null>;
  writeAuditLog(input: {
    boardId?: string | null;
    workspaceId?: string | null;
    actorId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  close(): Promise<void>;
}

/**
 * In-memory repository exclusively for local automated tests when PostgreSQL is unavailable.
 */
export class InMemoryApiRepository implements ApiRepository {
  mode: 'memory' = 'memory';
  private users = new Map<string, UserRecord>();
  private workspaces = new Map<string, WorkspaceRecord>();
  private workspaceMembers = new Map<string, Map<string, Role>>();
  private boards = new Map<string, BoardRecord>();
  private boardMembers = new Map<string, Map<string, Role>>();
  private shareLinks = new Map<string, ShareLinkRecord>();
  private comments = new Map<string, CommentRecord>();
  private notifications = new Map<string, NotificationRecord>();
  private aiJobs = new Map<string, AiJobRecord>();

  async migrate(): Promise<void> {}

  async createUser(input: { email: string; passwordHash: string; displayName: string; avatarColor: string }): Promise<UserRecord> {
    const email = input.email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === email) {
        const err = new Error('Email already exists') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
    }
    const user: UserRecord = {
      id: randomUUID(),
      email,
      passwordHash: input.passwordHash,
      displayName: input.displayName,
      avatarColor: input.avatarColor,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const lower = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === lower) return u;
    }
    return null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceRecord> {
    const ws: WorkspaceRecord = {
      id: randomUUID(),
      name: input.name,
      slug: input.slug,
      ownerId: input.ownerId,
      role: 'owner',
      createdAt: new Date().toISOString(),
    };
    this.workspaces.set(ws.id, ws);
    await this.addWorkspaceMember(ws.id, input.ownerId, 'owner');
    return ws;
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceRecord[]> {
    const res: WorkspaceRecord[] = [];
    for (const ws of this.workspaces.values()) {
      const role = this.workspaceMembers.get(ws.id)?.get(userId);
      if (role) res.push({ ...ws, role });
    }
    return res;
  }

  async addWorkspaceMember(workspaceId: string, userId: string, role: Role): Promise<void> {
    if (!this.workspaceMembers.has(workspaceId)) this.workspaceMembers.set(workspaceId, new Map());
    this.workspaceMembers.get(workspaceId)!.set(userId, role);
  }

  async createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
    templateKey?: string | null;
  }): Promise<BoardRecord> {
    const now = new Date().toISOString();
    const board: BoardRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      title: input.title,
      createdBy: input.createdBy,
      isEval: Boolean(input.isEval),
      templateKey: input.templateKey ?? null,
      objectCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.boards.set(board.id, board);
    await this.setBoardMember(board.id, input.createdBy, 'owner');
    return board;
  }

  async getBoard(boardId: string): Promise<BoardRecord | null> {
    return this.boards.get(boardId) ?? null;
  }

  async listBoardsForWorkspace(workspaceId: string, userId: string): Promise<BoardRecord[]> {
    const res: BoardRecord[] = [];
    for (const b of this.boards.values()) {
      if (b.workspaceId !== workspaceId) continue;
      const role = this.boardMembers.get(b.id)?.get(userId) ?? this.workspaceMembers.get(workspaceId)?.get(userId);
      if (role) res.push({ ...b, role });
    }
    return res;
  }

  async updateBoard(boardId: string, fields: { title?: string }): Promise<BoardRecord | null> {
    const b = this.boards.get(boardId);
    if (!b) return null;
    if (fields.title !== undefined) b.title = fields.title;
    b.updatedAt = new Date().toISOString();
    return b;
  }

  async deleteBoard(boardId: string): Promise<void> {
    this.boards.delete(boardId);
  }

  async setBoardMember(boardId: string, userId: string, role: Role): Promise<void> {
    if (!this.boardMembers.has(boardId)) this.boardMembers.set(boardId, new Map());
    this.boardMembers.get(boardId)!.set(userId, role);
  }

  async getBoardRole(boardId: string, userId: string): Promise<Role | null> {
    const direct = this.boardMembers.get(boardId)?.get(userId);
    if (direct) return direct;
    const b = this.boards.get(boardId);
    if (!b) return null;
    return this.workspaceMembers.get(b.workspaceId)?.get(userId) ?? null;
  }

  async listBoardMembers(boardId: string): Promise<BoardMemberRecord[]> {
    const map = this.boardMembers.get(boardId);
    if (!map) return [];
    const res: BoardMemberRecord[] = [];
    for (const [userId, role] of map.entries()) {
      const u = this.users.get(userId);
      if (u) {
        res.push({
          userId: u.id,
          email: u.email,
          displayName: u.displayName,
          avatarColor: u.avatarColor,
          role,
        });
      }
    }
    return res;
  }

  async createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    createdBy: string;
    expiresAt: string | null;
  }): Promise<ShareLinkRecord> {
    const link: ShareLinkRecord = {
      id: randomUUID(),
      boardId: input.boardId,
      tokenHash: input.tokenHash,
      role: input.role,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.shareLinks.set(link.id, link);
    return link;
  }

  async listShareLinks(boardId: string): Promise<ShareLinkRecord[]> {
    return Array.from(this.shareLinks.values()).filter((l) => l.boardId === boardId && !l.revokedAt);
  }

  async findShareLinkByHash(tokenHash: string): Promise<ShareLinkRecord | null> {
    for (const l of this.shareLinks.values()) {
      if (l.tokenHash === tokenHash && !l.revokedAt) return l;
    }
    return null;
  }

  async revokeShareLink(boardId: string, linkId: string): Promise<void> {
    const l = this.shareLinks.get(linkId);
    if (l && l.boardId === boardId) {
      l.revokedAt = new Date().toISOString();
    }
  }

  async createComment(input: {
    boardId: string;
    objectId: string | null;
    parentId: string | null;
    authorId: string | null;
    authorName: string;
    body: string;
    mentions: string[];
    source: 'user' | 'ai-critique';
  }): Promise<CommentRecord> {
    const now = new Date().toISOString();
    const comment: CommentRecord = {
      id: randomUUID(),
      ...input,
      resolved: false,
      createdAt: now,
      updatedAt: now,
    };
    this.comments.set(comment.id, comment);
    return comment;
  }

  async listComments(boardId: string): Promise<CommentRecord[]> {
    return Array.from(this.comments.values())
      .filter((c) => c.boardId === boardId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateComment(
    boardId: string,
    commentId: string,
    fields: { body?: string; resolved?: boolean }
  ): Promise<CommentRecord | null> {
    const c = this.comments.get(commentId);
    if (!c || c.boardId !== boardId) return null;
    if (fields.body !== undefined) c.body = fields.body;
    if (fields.resolved !== undefined) c.resolved = fields.resolved;
    c.updatedAt = new Date().toISOString();
    return c;
  }

  async createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationRecord> {
    const n: NotificationRecord = {
      id: randomUUID(),
      ...input,
      readAt: null,
      createdAt: new Date().toISOString(),
    };
    this.notifications.set(n.id, n);
    return n;
  }

  async listNotifications(userId: string): Promise<{ notifications: NotificationRecord[]; unreadCount: number }> {
    const list = Array.from(this.notifications.values())
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      notifications: list,
      unreadCount: list.filter((n) => !n.readAt).length,
    };
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<void> {
    const n = this.notifications.get(notificationId);
    if (n && n.userId === userId && !n.readAt) {
      n.readAt = new Date().toISOString();
    }
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const n of this.notifications.values()) {
      if (n.userId === userId && !n.readAt) n.readAt = now;
    }
  }

  async createAiJob(input: {
    boardId: string;
    requestedBy: string;
    type: AiJobType;
    input: Record<string, unknown>;
  }): Promise<AiJobRecord> {
    const now = new Date().toISOString();
    const job: AiJobRecord = {
      id: randomUUID(),
      boardId: input.boardId,
      requestedBy: input.requestedBy,
      type: input.type,
      status: 'queued',
      progress: 0,
      message: 'Queued',
      input: input.input,
      result: null,
      inverseOps: null,
      error: null,
      undoneAt: null,
      undoneBy: null,
      createdAt: now,
      updatedAt: now,
    };
    this.aiJobs.set(job.id, job);
    return job;
  }

  async getAiJob(jobId: string): Promise<AiJobRecord | null> {
    return this.aiJobs.get(jobId) ?? null;
  }

  async listAiJobs(boardId: string): Promise<AiJobRecord[]> {
    return Array.from(this.aiJobs.values())
      .filter((j) => j.boardId === boardId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updateAiJob(
    jobId: string,
    fields: {
      status?: AiJobStatus;
      progress?: number;
      message?: string;
      result?: Record<string, unknown> | null;
      inverseOps?: AiInverseOp[] | null;
      error?: string | null;
      undoneAt?: string | null;
      undoneBy?: string | null;
    }
  ): Promise<AiJobRecord | null> {
    const j = this.aiJobs.get(jobId);
    if (!j) return null;
    if (fields.status !== undefined) j.status = fields.status;
    if (fields.progress !== undefined) j.progress = fields.progress;
    if (fields.message !== undefined) j.message = fields.message;
    if (fields.result !== undefined) j.result = fields.result;
    if (fields.inverseOps !== undefined) j.inverseOps = fields.inverseOps;
    if (fields.error !== undefined) j.error = fields.error;
    if (fields.undoneAt !== undefined) j.undoneAt = fields.undoneAt;
    if (fields.undoneBy !== undefined) j.undoneBy = fields.undoneBy;
    j.updatedAt = new Date().toISOString();
    return j;
  }

  async writeAuditLog(): Promise<void> {}
  async close(): Promise<void> {}
}

/**
 * Production PostgreSQL repository.
 */
export class PostgresApiRepository implements ApiRepository {
  mode: 'postgres' = 'postgres';
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 20 });
  }

  async migrate(): Promise<void> {
    const here = dirname(fileURLToPath(import.meta.url));
    const sqlPath = join(here, 'migrations', '001_init.sql');
    const sql = await readFile(sqlPath, 'utf8');
    await this.pool.query(sql);
  }

  private mapUser(r: Record<string, unknown>): UserRecord {
    return {
      id: String(r.id),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      displayName: String(r.display_name),
      avatarColor: String(r.avatar_color),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  private mapBoard(r: Record<string, unknown>): BoardRecord {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      title: String(r.title),
      createdBy: String(r.created_by),
      isEval: Boolean(r.is_eval),
      templateKey: r.template_key ? String(r.template_key) : null,
      objectCount: Number(r.object_count ?? 0),
      role: r.role ? (String(r.role) as Role) : undefined,
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  private mapComment(r: Record<string, unknown>): CommentRecord {
    return {
      id: String(r.id),
      boardId: String(r.board_id),
      objectId: r.object_id ? String(r.object_id) : null,
      parentId: r.parent_id ? String(r.parent_id) : null,
      authorId: r.author_id ? String(r.author_id) : null,
      authorName: String(r.author_name ?? 'Anonymous'),
      body: String(r.body),
      mentions: Array.isArray(r.mentions) ? (r.mentions as string[]) : [],
      source: String(r.source) as 'user' | 'ai-critique',
      resolved: Boolean(r.resolved),
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  private mapAiJob(r: Record<string, unknown>): AiJobRecord {
    return {
      id: String(r.id),
      boardId: String(r.board_id),
      requestedBy: r.requested_by ? String(r.requested_by) : '',
      type: String(r.type) as AiJobType,
      status: String(r.status) as AiJobStatus,
      progress: Number(r.progress ?? 0),
      message: String(r.message ?? ''),
      input: (r.input as Record<string, unknown>) ?? {},
      result: (r.result as Record<string, unknown> | null) ?? null,
      inverseOps: (r.inverse_ops as AiInverseOp[] | null) ?? null,
      error: r.error ? String(r.error) : null,
      undoneAt: r.undone_at ? new Date(String(r.undone_at)).toISOString() : null,
      undoneBy: r.undone_by ? String(r.undone_by) : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
      updatedAt: new Date(String(r.updated_at)).toISOString(),
    };
  }

  async createUser(input: { email: string; passwordHash: string; displayName: string; avatarColor: string }): Promise<UserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (email, password_hash, display_name, avatar_color)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.email.toLowerCase(), input.passwordHash, input.displayName, input.avatarColor]
    );
    return this.mapUser(res.rows[0]);
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE email = $1`, [email.toLowerCase()]);
    return res.rows[0] ? this.mapUser(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
    return res.rows[0] ? this.mapUser(res.rows[0]) : null;
  }

  async createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceRecord> {
    const res = await this.pool.query(
      `INSERT INTO workspaces (name, slug, owner_id) VALUES ($1, $2, $3) RETURNING *`,
      [input.name, input.slug, input.ownerId]
    );
    const ws = res.rows[0];
    await this.addWorkspaceMember(String(ws.id), input.ownerId, 'owner');
    return {
      id: String(ws.id),
      name: String(ws.name),
      slug: String(ws.slug),
      ownerId: String(ws.owner_id),
      role: 'owner',
      createdAt: new Date(String(ws.created_at)).toISOString(),
    };
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceRecord[]> {
    const res = await this.pool.query(
      `SELECT w.*, wm.role
       FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = $1
       ORDER BY w.created_at DESC`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      slug: String(r.slug),
      ownerId: String(r.owner_id),
      role: String(r.role) as Role,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async addWorkspaceMember(workspaceId: string, userId: string, role: Role): Promise<void> {
    await this.pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [workspaceId, userId, role]
    );
  }

  async createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
    templateKey?: string | null;
  }): Promise<BoardRecord> {
    const res = await this.pool.query(
      `INSERT INTO boards (workspace_id, title, created_by, is_eval, template_key)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.workspaceId, input.title, input.createdBy, Boolean(input.isEval), input.templateKey ?? null]
    );
    const board = this.mapBoard(res.rows[0]);
    await this.setBoardMember(board.id, input.createdBy, 'owner');
    return board;
  }

  async getBoard(boardId: string): Promise<BoardRecord | null> {
    const res = await this.pool.query(`SELECT * FROM boards WHERE id = $1 AND deleted_at IS NULL`, [boardId]);
    return res.rows[0] ? this.mapBoard(res.rows[0]) : null;
  }

  async listBoardsForWorkspace(workspaceId: string, userId: string): Promise<BoardRecord[]> {
    const res = await this.pool.query(
      `SELECT b.*, COALESCE(bm.role, wm.role) AS role
       FROM boards b
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $2
       WHERE b.workspace_id = $1 AND b.deleted_at IS NULL AND COALESCE(bm.role, wm.role) IS NOT NULL
       ORDER BY b.updated_at DESC`,
      [workspaceId, userId]
    );
    return res.rows.map((r) => this.mapBoard(r));
  }

  async updateBoard(boardId: string, fields: { title?: string }): Promise<BoardRecord | null> {
    const res = await this.pool.query(
      `UPDATE boards SET title = COALESCE($2, title), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
      [boardId, fields.title ?? null]
    );
    return res.rows[0] ? this.mapBoard(res.rows[0]) : null;
  }

  async deleteBoard(boardId: string): Promise<void> {
    await this.pool.query(`UPDATE boards SET deleted_at = NOW() WHERE id = $1`, [boardId]);
  }

  async setBoardMember(boardId: string, userId: string, role: Role): Promise<void> {
    await this.pool.query(
      `INSERT INTO board_members (board_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [boardId, userId, role]
    );
  }

  async getBoardRole(boardId: string, userId: string): Promise<Role | null> {
    const res = await this.pool.query<{ role: Role }>(
      `SELECT COALESCE(bm.role, wm.role) AS role
       FROM boards b
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $2
       WHERE b.id = $1 AND b.deleted_at IS NULL`,
      [boardId, userId]
    );
    return res.rows[0]?.role ?? null;
  }

  async listBoardMembers(boardId: string): Promise<BoardMemberRecord[]> {
    const res = await this.pool.query(
      `SELECT u.id AS user_id, u.email, u.display_name, u.avatar_color, bm.role
       FROM board_members bm
       JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = $1
       ORDER BY bm.created_at ASC`,
      [boardId]
    );
    return res.rows.map((r) => ({
      userId: String(r.user_id),
      email: String(r.email),
      displayName: String(r.display_name),
      avatarColor: String(r.avatar_color),
      role: String(r.role) as Role,
    }));
  }

  async createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    createdBy: string;
    expiresAt: string | null;
  }): Promise<ShareLinkRecord> {
    const res = await this.pool.query(
      `INSERT INTO share_links (board_id, token_hash, role, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.boardId, input.tokenHash, input.role, input.createdBy, input.expiresAt]
    );
    const r = res.rows[0];
    return {
      id: String(r.id),
      boardId: String(r.board_id),
      tokenHash: String(r.token_hash),
      role: String(r.role) as Exclude<Role, 'owner'>,
      createdBy: String(r.created_by),
      expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      revokedAt: null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listShareLinks(boardId: string): Promise<ShareLinkRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM share_links WHERE board_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
      [boardId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      boardId: String(r.board_id),
      tokenHash: String(r.token_hash),
      role: String(r.role) as Exclude<Role, 'owner'>,
      createdBy: String(r.created_by),
      expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      revokedAt: null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async findShareLinkByHash(tokenHash: string): Promise<ShareLinkRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM share_links WHERE token_hash = $1 AND revoked_at IS NULL`,
      [tokenHash]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      boardId: String(r.board_id),
      tokenHash: String(r.token_hash),
      role: String(r.role) as Exclude<Role, 'owner'>,
      createdBy: String(r.created_by),
      expiresAt: r.expires_at ? new Date(String(r.expires_at)).toISOString() : null,
      revokedAt: null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async revokeShareLink(boardId: string, linkId: string): Promise<void> {
    await this.pool.query(
      `UPDATE share_links SET revoked_at = NOW() WHERE board_id = $1 AND id = $2`,
      [boardId, linkId]
    );
  }

  async createComment(input: {
    boardId: string;
    objectId: string | null;
    parentId: string | null;
    authorId: string | null;
    authorName: string;
    body: string;
    mentions: string[];
    source: 'user' | 'ai-critique';
  }): Promise<CommentRecord> {
    const res = await this.pool.query(
      `INSERT INTO comments (board_id, object_id, parent_id, author_id, author_name, body, mentions, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       RETURNING *`,
      [
        input.boardId,
        input.objectId,
        input.parentId,
        input.authorId,
        input.authorName,
        input.body,
        JSON.stringify(input.mentions),
        input.source,
      ]
    );
    return this.mapComment(res.rows[0]);
  }

  async listComments(boardId: string): Promise<CommentRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM comments WHERE board_id = $1 ORDER BY created_at ASC`,
      [boardId]
    );
    return res.rows.map((r) => this.mapComment(r));
  }

  async updateComment(
    boardId: string,
    commentId: string,
    fields: { body?: string; resolved?: boolean }
  ): Promise<CommentRecord | null> {
    const res = await this.pool.query(
      `UPDATE comments
       SET body = COALESCE($3, body),
           resolved = COALESCE($4, resolved),
           updated_at = NOW()
       WHERE board_id = $1 AND id = $2
       RETURNING *`,
      [boardId, commentId, fields.body ?? null, fields.resolved ?? null]
    );
    return res.rows[0] ? this.mapComment(res.rows[0]) : null;
  }

  async createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationRecord> {
    const res = await this.pool.query(
      `INSERT INTO notifications (user_id, board_id, comment_id, type, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [input.userId, input.boardId, input.commentId, input.type, JSON.stringify(input.payload)]
    );
    const r = res.rows[0];
    return {
      id: String(r.id),
      userId: String(r.user_id),
      boardId: String(r.board_id),
      commentId: r.comment_id ? String(r.comment_id) : null,
      type: String(r.type),
      payload: (r.payload as Record<string, unknown>) ?? {},
      readAt: r.read_at ? new Date(String(r.read_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async listNotifications(userId: string): Promise<{ notifications: NotificationRecord[]; unreadCount: number }> {
    const res = await this.pool.query(
      `SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [userId]
    );
    const notifications = res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      boardId: String(r.board_id),
      commentId: r.comment_id ? String(r.comment_id) : null,
      type: String(r.type),
      payload: (r.payload as Record<string, unknown>) ?? {},
      readAt: r.read_at ? new Date(String(r.read_at)).toISOString() : null,
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
    return {
      notifications,
      unreadCount: notifications.filter((n) => !n.readAt).length,
    };
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<void> {
    await this.pool.query(
      `UPDATE notifications SET read_at = NOW() WHERE id = $1 AND user_id = $2`,
      [notificationId, userId]
    );
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`,
      [userId]
    );
  }

  async createAiJob(input: {
    boardId: string;
    requestedBy: string;
    type: AiJobType;
    input: Record<string, unknown>;
  }): Promise<AiJobRecord> {
    const res = await this.pool.query(
      `INSERT INTO ai_jobs (board_id, requested_by, type, status, progress, message, input)
       VALUES ($1, $2, $3, 'queued', 0, 'Queued', $4::jsonb)
       RETURNING *`,
      [input.boardId, input.requestedBy, input.type, JSON.stringify(input.input)]
    );
    return this.mapAiJob(res.rows[0]);
  }

  async getAiJob(jobId: string): Promise<AiJobRecord | null> {
    const res = await this.pool.query(`SELECT * FROM ai_jobs WHERE id = $1`, [jobId]);
    return res.rows[0] ? this.mapAiJob(res.rows[0]) : null;
  }

  async listAiJobs(boardId: string): Promise<AiJobRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ai_jobs WHERE board_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [boardId]
    );
    return res.rows.map((r) => this.mapAiJob(r));
  }

  async updateAiJob(
    jobId: string,
    fields: {
      status?: AiJobStatus;
      progress?: number;
      message?: string;
      result?: Record<string, unknown> | null;
      inverseOps?: AiInverseOp[] | null;
      error?: string | null;
      undoneAt?: string | null;
      undoneBy?: string | null;
    }
  ): Promise<AiJobRecord | null> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [jobId];
    let idx = 2;
    const add = (col: string, val: unknown, json = false) => {
      sets.push(`${col} = $${idx++}${json ? '::jsonb' : ''}`);
      params.push(json && val !== null ? JSON.stringify(val) : val);
    };
    if (fields.status !== undefined) add('status', fields.status);
    if (fields.progress !== undefined) add('progress', fields.progress);
    if (fields.message !== undefined) add('message', fields.message);
    if (fields.result !== undefined) add('result', fields.result, true);
    if (fields.inverseOps !== undefined) add('inverse_ops', fields.inverseOps, true);
    if (fields.error !== undefined) add('error', fields.error);
    if (fields.undoneAt !== undefined) add('undone_at', fields.undoneAt);
    if (fields.undoneBy !== undefined) add('undone_by', fields.undoneBy);
    const res = await this.pool.query(
      `UPDATE ai_jobs SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      params
    );
    return res.rows[0] ? this.mapAiJob(res.rows[0]) : null;
  }

  async writeAuditLog(input: {
    boardId?: string | null;
    workspaceId?: string | null;
    actorId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs (board_id, workspace_id, actor_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        input.boardId ?? null,
        input.workspaceId ?? null,
        input.actorId ?? null,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        JSON.stringify(input.metadata ?? {}),
      ]
    );
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
