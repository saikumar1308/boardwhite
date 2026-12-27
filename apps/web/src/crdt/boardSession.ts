import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { IndexeddbPersistence } from 'y-indexeddb';
import {
  MSG_AI_UPDATE,
  MSG_AUTH_ERROR,
  MSG_AWARENESS,
  MSG_SERVER_EVENT,
  MSG_SYNC,
  ORIGINS,
  addObjectToDoc,
  createBoardDoc,
  createLocalUndoManager,
  decodeAiUpdateFrame,
  deleteObjectsFromDoc,
  getAiJobsMap,
  getMetaMap,
  getObjectsMap,
  listBoardObjects,
  patchObjectInDoc,
  yMapToBoardObject,
  type BoardObject,
  type BoardSummary,
  type CreateObjectInput,
  type PatchObjectInput,
  type Role,
  type ServerEventPayload,
} from '@mirro/shared';
import { SpatialIndex } from './spatialIndex';

export interface PeerPresence {
  clientId: number;
  userId: string;
  name: string;
  color: string;
  role: Role;
  cursor: { x: number; y: number } | null;
  selectedIds: string[];
}

export interface LiveAiJob {
  id: string;
  type: string;
  status: string;
  progress: number;
  message: string;
  prompt?: string;
  error?: string | null;
  undone?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export type ConnectionState = 'connecting' | 'connected' | 'offline' | 'error';

export class BoardSession {
  readonly boardId: string;
  readonly doc: Y.Doc;
  readonly undoManager: Y.UndoManager;
  readonly awareness: awarenessProtocol.Awareness;
  readonly spatialIndex = new SpatialIndex();

  private persistence: IndexeddbPersistence | null = null;
  private ws: WebSocket | null = null;
  private token: string;
  private user: { id: string; displayName: string; avatarColor: string; role: Role };
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private destroyed = false;

  connectionState: ConnectionState = 'connecting';
  loadTimeMs: number | null = null;
  canUndo = false;
  canRedo = false;

  onObjectsChanged?: () => void;
  onPeersChanged?: (peers: PeerPresence[]) => void;
  onStateChanged?: (state: ConnectionState) => void;
  onUndoChanged?: (canUndo: boolean, canRedo: boolean) => void;
  onSummaryChanged?: (summary: BoardSummary | null) => void;
  onAiJobsChanged?: (jobs: LiveAiJob[]) => void;
  onServerEvent?: (event: ServerEventPayload) => void;
  onAuthError?: (code: string, message: string) => void;

  constructor(options: {
    boardId: string;
    token: string;
    user: { id: string; displayName: string; avatarColor: string; role: Role };
  }) {
    this.boardId = options.boardId;
    this.token = options.token;
    this.user = options.user;

    this.doc = createBoardDoc();
    this.undoManager = createLocalUndoManager(this.doc);
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    this.awareness.setLocalState({
      user: {
        id: this.user.id,
        name: this.user.displayName,
        color: this.user.avatarColor,
        role: this.user.role,
      },
      cursor: null,
      selectedIds: [],
    });

    this.undoManager.on('stack-item-added', this.emitUndoState);
    this.undoManager.on('stack-item-popped', this.emitUndoState);
    this.undoManager.on('stack-cleared', this.emitUndoState);

    this.doc.on('update', this.handleLocalDocUpdate);
    this.awareness.on('update', this.handleLocalAwarenessUpdate);

    getObjectsMap(this.doc).observeDeep(this.handleObjectsObserveDeep);
    getMetaMap(this.doc).observe(this.handleMetaObserve);
    getAiJobsMap(this.doc).observeDeep(this.handleAiJobsObserve);
  }

  async start(fetchSnapshotBinary: () => Promise<Uint8Array>): Promise<void> {
    const startTs = performance.now();

    // Local offline persistence via IndexedDB (hydrated outside UndoManager)
    try {
      this.persistence = new IndexeddbPersistence(`mirro-board-${this.boardId}`, this.doc);
      await this.persistence.whenSynced;
      this.spatialIndex.rebuild(listBoardObjects(this.doc));
      this.onObjectsChanged?.();
    } catch {
      // IndexedDB unavailable in private/restricted browsers
    }

    // Fast binary snapshot transfer for sub-2s 2,000-object load
    try {
      const snap = await fetchSnapshotBinary();
      if (snap.byteLength > 0) {
        Y.applyUpdate(this.doc, snap, ORIGINS.HYDRATE);
        this.spatialIndex.rebuild(listBoardObjects(this.doc));
        this.loadTimeMs = Math.round(performance.now() - startTs);
        this.onObjectsChanged?.();
        this.emitSummary();
        this.emitAiJobs();
      }
    } catch {
      // Proceed to WebSocket sync / offline state
    }

    this.connectWs();
  }

  private resolveWsUrl(): string {
    const customBase = import.meta.env.VITE_WS_URL as string | undefined;
    if (customBase) {
      return `${customBase.replace(/\/+$/, '')}/ws?boardId=${encodeURIComponent(this.boardId)}&token=${encodeURIComponent(this.token)}`;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws?boardId=${encodeURIComponent(this.boardId)}&token=${encodeURIComponent(this.token)}`;
  }

  private connectWs(): void {
    if (this.destroyed) return;
    this.setState('connecting');

    const ws = new WebSocket(this.resolveWsUrl());
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed) return;
      this.reconnectAttempt = 0;
      this.setState('connected');

      // Initiate y-protocols SyncStep1
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeSyncStep1(enc, this.doc);
      ws.send(encoding.toUint8Array(enc));

      // Broadcast initial awareness presence
      const awEnc = encoding.createEncoder();
      encoding.writeVarUint(awEnc, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])
      );
      ws.send(encoding.toUint8Array(awEnc));
    };

    ws.onmessage = (evt) => {
      if (typeof evt.data === 'string') return;
      const data = new Uint8Array(evt.data as ArrayBuffer);
      try {
        const decoder = decoding.createDecoder(data);
        const messageType = decoding.readVarUint(decoder);

        if (messageType === MSG_SYNC) {
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, MSG_SYNC);
          syncProtocol.readSyncMessage(decoder, enc, this.doc, ORIGINS.REMOTE);
          if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
            ws.send(encoding.toUint8Array(enc));
          }
          return;
        }

        if (messageType === MSG_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder);
          awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ORIGINS.REMOTE);
          this.emitPeers();
          return;
        }

        if (messageType === MSG_AI_UPDATE) {
          // Preserve AI_WORKER / AI_UNDO origin so local Y.UndoManager ignores it
          const { origin, update } = decodeAiUpdateFrame(data);
          Y.applyUpdate(this.doc, update, origin);
          return;
        }

        if (messageType === MSG_AUTH_ERROR) {
          const payload = JSON.parse(decoding.readVarString(decoder)) as { code: string; message: string };
          this.onAuthError?.(payload.code, payload.message);
          return;
        }

        if (messageType === MSG_SERVER_EVENT) {
          const event = JSON.parse(decoding.readVarString(decoder)) as ServerEventPayload;
          this.onServerEvent?.(event);
        }
      } catch (err) {
        console.error('[mirro] WS message error:', err);
      }
    };

    ws.onclose = () => {
      if (this.destroyed) return;
      this.setState('offline');
      const delay = Math.min(1000 * 2 ** this.reconnectAttempt, 10_000);
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.connectWs(), delay);
    };

    ws.onerror = () => {
      if (!this.destroyed) this.setState('offline');
    };
  }

  private handleLocalDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin !== ORIGINS.LOCAL && origin !== this.undoManager) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.ws.send(encoding.toUint8Array(enc));
  };

  private handleLocalAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (origin === ORIGINS.REMOTE) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const changed = added.concat(updated, removed);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
    this.ws.send(encoding.toUint8Array(enc));
  };

  private handleObjectsObserveDeep = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>): void => {
    const objects = getObjectsMap(this.doc);
    let touchedMany = false;
    const changedIds = new Set<string>();

    for (const evt of events) {
      if (evt.target === objects && evt instanceof Y.YMapEvent) {
        evt.keysChanged.forEach((key) => changedIds.add(key));
      } else if (evt.path.length > 0) {
        changedIds.add(String(evt.path[0]));
      } else {
        touchedMany = true;
      }
    }

    if (touchedMany || changedIds.size > 150) {
      this.spatialIndex.rebuild(listBoardObjects(this.doc));
    } else {
      for (const id of changedIds) {
        const yMap = objects.get(id);
        if (yMap instanceof Y.Map) {
          this.spatialIndex.upsert(yMapToBoardObject(id, yMap));
        } else {
          this.spatialIndex.remove(id);
        }
      }
    }

    this.onObjectsChanged?.();
  };

  private handleMetaObserve = (): void => {
    this.emitSummary();
  };

  private handleAiJobsObserve = (): void => {
    this.emitAiJobs();
  };

  private emitSummary(): void {
    const summary = getMetaMap(this.doc).get('summary') as BoardSummary | undefined;
    this.onSummaryChanged?.(summary ?? null);
  }

  private emitAiJobs(): void {
    const jobsMap = getAiJobsMap(this.doc);
    const list: LiveAiJob[] = [];
    jobsMap.forEach((m, id) => {
      if (!(m instanceof Y.Map)) return;
      const json = m.toJSON() as Record<string, unknown>;
      list.push({
        id,
        type: String(json.type ?? 'ai'),
        status: String(json.status ?? 'queued'),
        progress: Number(json.progress ?? 0),
        message: String(json.message ?? ''),
        prompt: typeof json.prompt === 'string' ? json.prompt : undefined,
        error: typeof json.error === 'string' ? json.error : null,
        undone: Boolean(json.undone),
        createdAt: typeof json.createdAt === 'number' ? json.createdAt : undefined,
        updatedAt: typeof json.updatedAt === 'number' ? json.updatedAt : undefined,
      });
    });
    list.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    this.onAiJobsChanged?.(list);
  }

  private emitPeers(): void {
    const peers: PeerPresence[] = [];
    this.awareness.getStates().forEach((state, clientId) => {
      if (clientId === this.doc.clientID) return;
      const s = state as {
        user?: { id: string; name: string; color: string; role: Role };
        cursor?: { x: number; y: number } | null;
        selectedIds?: string[];
      };
      if (!s.user) return;
      peers.push({
        clientId,
        userId: s.user.id,
        name: s.user.name,
        color: s.user.color,
        role: s.user.role,
        cursor: s.cursor ?? null,
        selectedIds: s.selectedIds ?? [],
      });
    });
    this.onPeersChanged?.(peers);
  }

  private emitUndoState = (): void => {
    this.canUndo = this.undoManager.undoStack.length > 0;
    this.canRedo = this.undoManager.redoStack.length > 0;
    this.onUndoChanged?.(this.canUndo, this.canRedo);
  };

  private setState(state: ConnectionState): void {
    this.connectionState = state;
    this.onStateChanged?.(state);
  }

  setCursor(cursor: { x: number; y: number } | null, selectedIds?: string[]): void {
    const prev = this.awareness.getLocalState() ?? {};
    this.awareness.setLocalState({
      ...prev,
      cursor,
      ...(selectedIds !== undefined ? { selectedIds } : {}),
    });
  }

  createObject(input: CreateObjectInput): BoardObject {
    const id = input.id ?? crypto.randomUUID();
    return addObjectToDoc(this.doc, { ...input, id }, this.user.id, ORIGINS.LOCAL);
  }

  patchObject(id: string, patch: PatchObjectInput): BoardObject | null {
    return patchObjectInDoc(this.doc, id, patch, this.user.id, ORIGINS.LOCAL);
  }

  patchObjectsBatch(patches: Array<{ id: string; patch: PatchObjectInput }>): void {
    const objects = getObjectsMap(this.doc);
    this.doc.transact(() => {
      const now = Date.now();
      for (const { id, patch } of patches) {
        const existing = objects.get(id);
        if (!(existing instanceof Y.Map)) continue;
        for (const [k, v] of Object.entries(patch)) {
          if (v !== undefined) existing.set(k, v);
        }
        existing.set('updatedBy', this.user.id);
        existing.set('updatedAt', now);
      }
    }, ORIGINS.LOCAL);
  }

  deleteObjects(ids: string[]): void {
    deleteObjectsFromDoc(this.doc, ids, ORIGINS.LOCAL);
  }

  undo(): void {
    this.undoManager.undo();
  }

  redo(): void {
    this.undoManager.redo();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.doc.off('update', this.handleLocalDocUpdate);
    this.awareness.off('update', this.handleLocalAwarenessUpdate);
    void this.persistence?.destroy();
    this.undoManager.destroy();
    this.awareness.destroy();
    this.doc.destroy();
  }
}
