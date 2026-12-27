import type {
  AiJobRecord,
  AiJobType,
  BoardObject,
  Role,
  TemplateKey,
} from '@mirro/shared';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '/api';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarColor: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  role?: Role;
}

export interface BoardMeta {
  id: string;
  workspaceId: string;
  title: string;
  objectCount: number;
  role?: Role;
  updatedAt: string;
}

export interface BoardMember {
  userId: string;
  email: string;
  displayName: string;
  avatarColor: string;
  role: Role;
}

export interface CommentItem {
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
}

export interface NotificationItem {
  id: string;
  userId: string;
  boardId: string;
  commentId: string | null;
  type: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface SnapshotVersion {
  id: string;
  boardId: string;
  seq: number;
  label: string;
  kind: string;
  byteSize: number;
  objectCount: number;
  createdAt: string;
}

export class ApiClient {
  token: string | null = null;

  constructor(token: string | null = null) {
    this.token = token;
  }

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) msg = body.error;
      } catch {}
      throw new Error(msg);
    }
    return (await res.json()) as T;
  }

  register(email: string, password: string, displayName: string) {
    return this.req<{ token: string; user: AuthUser; workspace: Workspace }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    });
  }

  login(email: string, password: string) {
    return this.req<{ token: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  me() {
    return this.req<{ user: AuthUser }>('/auth/me');
  }

  listWorkspaces() {
    return this.req<{ workspaces: Workspace[] }>('/workspaces');
  }

  createWorkspace(name: string) {
    return this.req<{ workspace: Workspace }>('/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  listBoards(workspaceId: string) {
    return this.req<{ boards: BoardMeta[] }>(`/workspaces/${workspaceId}/boards`);
  }

  createBoard(workspaceId: string, title: string, templateKey?: TemplateKey) {
    return this.req<{ board: BoardMeta }>(`/workspaces/${workspaceId}/boards`, {
      method: 'POST',
      body: JSON.stringify({ title, templateKey }),
    });
  }

  getBoard(boardId: string) {
    return this.req<{ board: BoardMeta; members: BoardMember[] }>(`/boards/${boardId}`);
  }

  updateBoard(boardId: string, title: string) {
    return this.req<{ board: BoardMeta }>(`/boards/${boardId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  applyTemplate(boardId: string, templateKey: TemplateKey) {
    return this.req<{ applied: boolean; objectCount: number }>(`/boards/${boardId}/templates/${templateKey}`, {
      method: 'POST',
    });
  }

  seedBenchmark(boardId: string, count = 2000) {
    return this.req<{ seeded: number; objectCount: number }>(`/boards/${boardId}/seed-benchmark`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    });
  }

  async fetchSnapshotBinary(boardId: string): Promise<Uint8Array> {
    const res = await fetch(`${API_BASE}/boards/${boardId}/snapshot.bin`, {
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
    });
    if (!res.ok) throw new Error(`Snapshot download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }

  listVersions(boardId: string) {
    return this.req<{ versions: SnapshotVersion[] }>(`/boards/${boardId}/versions`);
  }

  createSnapshot(boardId: string, label: string) {
    return this.req<{ snapshot: SnapshotVersion }>(`/boards/${boardId}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
  }

  compact(boardId: string) {
    return this.req<{ snapshot: SnapshotVersion }>(`/boards/${boardId}/snapshots/compact`, {
      method: 'POST',
    });
  }

  restoreVersion(boardId: string, versionId: string) {
    return this.req<{ snapshot: SnapshotVersion; diff: Record<string, number> }>(
      `/boards/${boardId}/versions/${versionId}/restore`,
      { method: 'POST' }
    );
  }

  listComments(boardId: string) {
    return this.req<{ comments: CommentItem[] }>(`/boards/${boardId}/comments`);
  }

  createComment(boardId: string, body: string, objectId?: string | null, parentId?: string | null) {
    return this.req<{ comment: CommentItem }>(`/boards/${boardId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body, objectId: objectId ?? null, parentId: parentId ?? null }),
    });
  }

  resolveComment(boardId: string, commentId: string, resolved: boolean) {
    return this.req<{ comment: CommentItem }>(`/boards/${boardId}/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved }),
    });
  }

  listNotifications() {
    return this.req<{ notifications: NotificationItem[]; unreadCount: number }>('/notifications');
  }

  markNotificationRead(id: string) {
    return this.req<{ ok: boolean }>(`/notifications/${id}/read`, { method: 'POST' });
  }

  markAllNotificationsRead() {
    return this.req<{ ok: boolean }>('/notifications/read-all', { method: 'POST' });
  }

  createShareLink(boardId: string, role: 'editor' | 'commenter' | 'viewer') {
    return this.req<{ link: { id: string; role: Role; token: string } }>(`/boards/${boardId}/share-links`, {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
  }

  listShareLinks(boardId: string) {
    return this.req<{ links: Array<{ id: string; role: Role; createdAt: string }> }>(
      `/boards/${boardId}/share-links`
    );
  }

  revokeShareLink(boardId: string, linkId: string) {
    return this.req<{ revoked: boolean }>(`/boards/${boardId}/share-links/${linkId}`, {
      method: 'DELETE',
    });
  }

  joinShareLink(token: string) {
    return this.req<{ boardId: string; role: Role }>(`/share/${encodeURIComponent(token)}/join`, {
      method: 'POST',
    });
  }

  listAiJobs(boardId: string) {
    return this.req<{ jobs: AiJobRecord[] }>(`/boards/${boardId}/ai/jobs`);
  }

  createAiJob(
    boardId: string,
    payload: { type: AiJobType; prompt?: string; selectedObjectIds?: string[]; transcript?: string }
  ) {
    return this.req<{ job: AiJobRecord }>(`/boards/${boardId}/ai/jobs`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  voiceToStickies(boardId: string, transcript: string) {
    return this.req<{ job: AiJobRecord }>(`/boards/${boardId}/ai/voice`, {
      method: 'POST',
      body: JSON.stringify({ transcript }),
    });
  }

  undoAiJob(boardId: string, jobId: string) {
    return this.req<{ undone: boolean; job: AiJobRecord }>(`/boards/${boardId}/ai/jobs/${jobId}/undo`, {
      method: 'POST',
    });
  }

  listObjects(boardId: string) {
    return this.req<{ objects: BoardObject[] }>(`/boards/${boardId}/objects`);
  }
}

export const api = new ApiClient();
