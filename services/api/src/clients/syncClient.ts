import type {
  AiInverseOp,
  BoardObject,
  CreateObjectInput,
  PatchObjectInput,
  ServerEventPayload,
} from '@mirro/shared';

export class SyncClientError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class SyncClient {
  private baseUrl: string;
  private internalSecret: string;

  constructor(baseUrl: string, internalSecret: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.internalSecret = internalSecret;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-internal-secret': this.internalSecret,
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const text = await res.text();
      let msg = text;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        msg = parsed.error ?? text;
      } catch {}
      throw new SyncClientError(res.status, msg || `sync-server responded ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async listObjects(boardId: string): Promise<BoardObject[]> {
    const res = await this.request<{ objects: BoardObject[] }>(
      `/internal/boards/${encodeURIComponent(boardId)}/objects`
    );
    return res.objects;
  }

  async createObject(
    boardId: string,
    input: CreateObjectInput,
    actorId: string
  ): Promise<{ id: string; object: BoardObject }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/objects`, {
      method: 'POST',
      body: JSON.stringify({ ...input, actorId }),
    });
  }

  async patchObject(
    boardId: string,
    objectId: string,
    patch: PatchObjectInput,
    actorId: string
  ): Promise<{ id: string; object: BoardObject }> {
    return this.request(
      `/internal/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(objectId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ ...patch, actorId }),
      }
    );
  }

  async deleteObject(boardId: string, objectId: string): Promise<{ deleted: boolean; id: string }> {
    return this.request(
      `/internal/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(objectId)}`,
      { method: 'DELETE' }
    );
  }

  async seedObjects(
    boardId: string,
    objects: Array<CreateObjectInput & { id?: string }>,
    actorId: string,
    options?: { compact?: boolean; label?: string }
  ): Promise<{ count: number }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/seed`, {
      method: 'POST',
      body: JSON.stringify({ objects, actorId, ...options }),
    });
  }

  async getSnapshotBinary(boardId: string): Promise<{ bytes: Buffer; objectCount: string }> {
    const res = await fetch(
      `${this.baseUrl}/internal/boards/${encodeURIComponent(boardId)}/snapshot.bin`,
      {
        headers: { 'x-internal-secret': this.internalSecret },
      }
    );
    if (!res.ok) {
      throw new SyncClientError(res.status, `Failed to load binary snapshot (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    return {
      bytes: Buffer.from(arr),
      objectCount: res.headers.get('X-Object-Count') ?? '0',
    };
  }

  async compact(
    boardId: string,
    label: string,
    actorId: string,
    kind: 'manual' | 'compacted' | 'auto' = 'manual'
  ): Promise<{ snapshot: Record<string, unknown> }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/compact`, {
      method: 'POST',
      body: JSON.stringify({ label, kind, actorId }),
    });
  }

  async listVersions(boardId: string): Promise<{ versions: Array<Record<string, unknown>> }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/versions`);
  }

  async restoreVersion(
    boardId: string,
    versionId: string,
    actorId: string
  ): Promise<{
    snapshot: Record<string, unknown>;
    preRestoreSnapshot: Record<string, unknown>;
    diff: { updatedCount: number; deletedCount: number; createdCount: number };
  }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ versionId, actorId }),
    });
  }

  async aiUndo(
    boardId: string,
    jobId: string,
    inverseOps: AiInverseOp[]
  ): Promise<{ undone: boolean; objectCount: number }> {
    return this.request(`/internal/boards/${encodeURIComponent(boardId)}/ai-undo`, {
      method: 'POST',
      body: JSON.stringify({ jobId, inverseOps }),
    });
  }

  async updateAiJobStatus(
    boardId: string,
    status: {
      id: string;
      type: string;
      status: string;
      progress: number;
      message: string;
      prompt?: string;
      requestedBy?: string;
      createdObjectIds?: string[];
      parentFrameId?: string | null;
      summary?: unknown;
      error?: string | null;
      undone?: boolean;
    }
  ): Promise<void> {
    await this.request(`/internal/boards/${encodeURIComponent(boardId)}/ai-job-status`, {
      method: 'POST',
      body: JSON.stringify(status),
    });
  }

  async broadcastEvent(boardId: string, event: ServerEventPayload): Promise<void> {
    await this.request(`/internal/boards/${encodeURIComponent(boardId)}/event`, {
      method: 'POST',
      body: JSON.stringify(event),
    });
  }
}
