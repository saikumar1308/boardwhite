import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import type { WebSocket } from 'ws';
import {
  MSG_AWARENESS,
  MSG_SYNC,
  ORIGINS,
  REDIS_CHANNELS,
  applyCompensatingRestore,
  createBoardDoc,
  decodePubSubAwareness,
  decodePubSubSync,
  encodeAiUpdateFrame,
  encodePubSubAwareness,
  encodePubSubSync,
  encodeServerEventFrame,
  getObjectsMap,
  isAiOrigin,
  type Role,
  type ServerEventPayload,
  type TransactionOrigin,
} from '@mirro/shared';
import type { PubSubAdapter } from './redisAdapter.js';
import type { SnapshotKind, SnapshotRecord, SyncStorage } from './storage.js';

export interface ConnectedClient {
  ws: WebSocket;
  userId: string;
  displayName: string;
  avatarColor: string;
  role: Role;
  awarenessClientIds: Set<number>;
}

const REMOTE_PUBSUB_ORIGIN = '__pubsub_remote__';

export class BoardRoom {
  readonly boardId: string;
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly clients = new Set<ConnectedClient>();

  private instanceId: string;
  private storage: SyncStorage;
  private pubsub: PubSubAdapter;
  private compactionFrameThreshold: number;
  private compactionByteThreshold: number;

  private currentSeq = 0;
  private pendingFrames = 0;
  private pendingBytes = 0;
  private compacting = false;
  private persistChain: Promise<void> = Promise.resolve();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private destroyed = false;

  constructor(options: {
    boardId: string;
    instanceId: string;
    storage: SyncStorage;
    pubsub: PubSubAdapter;
    compactionFrameThreshold: number;
    compactionByteThreshold: number;
  }) {
    this.boardId = options.boardId;
    this.instanceId = options.instanceId;
    this.storage = options.storage;
    this.pubsub = options.pubsub;
    this.compactionFrameThreshold = options.compactionFrameThreshold;
    this.compactionByteThreshold = options.compactionByteThreshold;

    this.doc = createBoardDoc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    this.doc.on('update', this.handleDocUpdate);
    this.awareness.on('update', this.handleAwarenessUpdate);
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const title = await this.storage.getBoardTitle(this.boardId);
      const snapshot = await this.storage.loadLatestSnapshot(this.boardId);
      const uncompacted = await this.storage.loadUncompactedFrames(this.boardId);

      this.doc.transact(() => {
        if (snapshot) {
          Y.applyUpdate(this.doc, snapshot.bytes, ORIGINS.HYDRATE);
          this.currentSeq = Math.max(this.currentSeq, snapshot.record.seq);
        }
        if (uncompacted.length > 0) {
          const merged = Y.mergeUpdates(uncompacted.map((f) => f.updateBlob));
          Y.applyUpdate(this.doc, merged, ORIGINS.HYDRATE);
          this.currentSeq = Math.max(this.currentSeq, uncompacted[uncompacted.length - 1].seq);
          this.pendingFrames = uncompacted.length;
          this.pendingBytes = uncompacted.reduce((sum, f) => sum + f.byteSize, 0);
        }
        const meta = this.doc.getMap('meta');
        if (!meta.has('schemaVersion')) {
          meta.set('schemaVersion', 1);
        }
        if (title && meta.get('title') !== title) {
          meta.set('title', title);
        }
      }, ORIGINS.HYDRATE);

      await this.pubsub.subscribe(REDIS_CHANNELS.sync(this.boardId), this.handlePubSubSync);
      await this.pubsub.subscribe(REDIS_CHANNELS.awareness(this.boardId), this.handlePubSubAwareness);
      await this.pubsub.subscribe(REDIS_CHANNELS.events(this.boardId), this.handlePubSubEvent);

      this.initialized = true;
    })();

    return this.initPromise;
  }

  private handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.destroyed || origin === ORIGINS.HYDRATE) return;

    const isFromPubSub = origin === REMOTE_PUBSUB_ORIGIN || (typeof origin === 'object' && origin !== null && 'fromPubSub' in origin);
    const effectiveOrigin: TransactionOrigin =
      typeof origin === 'object' && origin !== null && 'origin' in origin
        ? ((origin as { origin: TransactionOrigin }).origin)
        : typeof origin === 'string' && origin !== REMOTE_PUBSUB_ORIGIN
          ? (origin as TransactionOrigin)
          : ORIGINS.REMOTE;

    // Broadcast to local WebSocket clients
    if (isAiOrigin(effectiveOrigin)) {
      const aiFrame = encodeAiUpdateFrame(update, effectiveOrigin);
      this.broadcastRaw(aiFrame);
    } else {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const syncFrame = encoding.toUint8Array(encoder);

      // Skip echoing back to the exact originating client socket if origin is a ConnectedClient
      const skipWs =
        typeof origin === 'object' && origin !== null && 'ws' in origin
          ? (origin as { ws: WebSocket }).ws
          : undefined;
      this.broadcastRaw(syncFrame, skipWs);
    }

    // Only the originating replica persists the incremental frame & publishes to Redis
    if (!isFromPubSub) {
      const actorId =
        typeof origin === 'object' && origin !== null && 'userId' in origin
          ? String((origin as { userId: string }).userId)
          : null;

      this.persistChain = this.persistChain
        .then(async () => {
          const frame = await this.storage.appendUpdateFrame({
            boardId: this.boardId,
            origin: effectiveOrigin,
            actorId,
            updateBlob: update,
            objectCount: getObjectsMap(this.doc).size,
          });
          this.currentSeq = Math.max(this.currentSeq, frame.seq);
          this.pendingFrames += 1;
          this.pendingBytes += frame.byteSize;
          if (
            this.pendingFrames >= this.compactionFrameThreshold ||
            this.pendingBytes >= this.compactionByteThreshold
          ) {
            void this.compact('Auto compaction', 'compacted', null);
          }
        })
        .catch((err) => {
          console.error(`[sync-server] Failed to persist frame for board ${this.boardId}:`, err);
        });

      void this.pubsub.publish(
        REDIS_CHANNELS.sync(this.boardId),
        encodePubSubSync(this.instanceId, effectiveOrigin, update)
      );
    }
  };

  private handleAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (this.destroyed) return;
    const changedClients = added.concat(updated, removed);
    const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients);

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessUpdate);
    this.broadcastRaw(encoding.toUint8Array(encoder));

    const isFromPubSub = origin === REMOTE_PUBSUB_ORIGIN;
    if (!isFromPubSub) {
      void this.pubsub.publish(
        REDIS_CHANNELS.awareness(this.boardId),
        encodePubSubAwareness(this.instanceId, awarenessUpdate)
      );
    }
  };

  private handlePubSubSync = (_channel: string, payload: Buffer): void => {
    try {
      const { instanceId, origin, update } = decodePubSubSync(payload);
      if (instanceId === this.instanceId) return;
      Y.applyUpdate(this.doc, update, { fromPubSub: true, origin });
    } catch (err) {
      console.error(`[sync-server] Invalid pubsub sync payload for ${this.boardId}:`, err);
    }
  };

  private handlePubSubAwareness = (_channel: string, payload: Buffer): void => {
    try {
      const { instanceId, awarenessUpdate } = decodePubSubAwareness(payload);
      if (instanceId === this.instanceId) return;
      awarenessProtocol.applyAwarenessUpdate(this.awareness, awarenessUpdate, REMOTE_PUBSUB_ORIGIN);
    } catch (err) {
      console.error(`[sync-server] Invalid pubsub awareness payload for ${this.boardId}:`, err);
    }
  };

  private handlePubSubEvent = (_channel: string, payload: Buffer): void => {
    try {
      const parsed = JSON.parse(payload.toString('utf8')) as { instanceId: string; event: ServerEventPayload };
      if (parsed.instanceId === this.instanceId) return;
      this.broadcastRaw(encodeServerEventFrame(parsed.event));
    } catch (err) {
      console.error(`[sync-server] Invalid pubsub event payload for ${this.boardId}:`, err);
    }
  };

  broadcastRaw(data: Uint8Array, skipWs?: WebSocket): void {
    for (const client of this.clients) {
      if (skipWs && client.ws === skipWs) continue;
      if (client.ws.readyState === 1 /* OPEN */) {
        client.ws.send(data, { binary: true });
      }
    }
  }

  async broadcastEvent(event: ServerEventPayload): Promise<void> {
    this.broadcastRaw(encodeServerEventFrame(event));
    await this.pubsub.publish(
      REDIS_CHANNELS.events(this.boardId),
      Buffer.from(JSON.stringify({ instanceId: this.instanceId, event }), 'utf8')
    );
  }

  async flushPersistence(): Promise<void> {
    await this.persistChain;
  }

  async compact(
    label: string,
    kind: SnapshotKind = 'compacted',
    createdBy: string | null = null
  ): Promise<SnapshotRecord> {
    if (this.compacting && kind === 'compacted') {
      const existing = await this.storage.loadLatestSnapshot(this.boardId);
      if (existing) return existing.record;
    }
    this.compacting = true;
    try {
      await this.flushPersistence();
      const snapshotBytes = Y.encodeStateAsUpdate(this.doc);
      const stateVector = Y.encodeStateVector(this.doc);
      const objectCount = getObjectsMap(this.doc).size;
      const snap = await this.storage.saveSnapshot({
        boardId: this.boardId,
        seq: this.currentSeq,
        label,
        kind,
        bytes: snapshotBytes,
        stateVector,
        objectCount,
        createdBy,
        markFramesCompactedUpToSeq: kind === 'pre_restore' ? undefined : this.currentSeq,
      });
      if (kind !== 'pre_restore') {
        this.pendingFrames = 0;
        this.pendingBytes = 0;
        await this.broadcastEvent({
          type: 'compacted',
          boardId: this.boardId,
          data: { snapshotId: snap.id, seq: snap.seq, byteSize: snap.byteSize },
          timestamp: Date.now(),
        });
      }
      return snap;
    } finally {
      this.compacting = false;
    }
  }

  async restoreVersion(versionId: string, actorId: string): Promise<{
    snapshot: SnapshotRecord;
    preRestoreSnapshot: SnapshotRecord;
    diff: { updatedCount: number; deletedCount: number; createdCount: number };
  }> {
    await this.flushPersistence();
    const target = await this.storage.loadSnapshotById(this.boardId, versionId);
    if (!target) {
      throw new Error(`Snapshot ${versionId} not found`);
    }

    const preRestoreSnapshot = await this.compact(`Before restoring ${target.record.label}`, 'pre_restore', actorId);

    const diff = applyCompensatingRestore(this.doc, target.bytes, actorId, versionId);
    await this.flushPersistence();

    const snapshot = await this.compact(`Restored: ${target.record.label}`, 'restore', actorId);
    await this.broadcastEvent({
      type: 'snapshot_restored',
      boardId: this.boardId,
      data: { versionId, snapshotId: snapshot.id, restoredBy: actorId, diff },
      timestamp: Date.now(),
    });

    return { snapshot, preRestoreSnapshot, diff };
  }

  removeClient(client: ConnectedClient): void {
    this.clients.delete(client);
    if (client.awarenessClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        this.awareness,
        Array.from(client.awarenessClientIds),
        'disconnect'
      );
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    await this.flushPersistence();
    this.doc.off('update', this.handleDocUpdate);
    this.awareness.off('update', this.handleAwarenessUpdate);
    await Promise.allSettled([
      this.pubsub.unsubscribe(REDIS_CHANNELS.sync(this.boardId)),
      this.pubsub.unsubscribe(REDIS_CHANNELS.awareness(this.boardId)),
      this.pubsub.unsubscribe(REDIS_CHANNELS.events(this.boardId)),
    ]);
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export class RoomManager {
  private rooms = new Map<string, BoardRoom>();
  private instanceId: string;
  private storage: SyncStorage;
  private pubsub: PubSubAdapter;
  private compactionFrameThreshold: number;
  private compactionByteThreshold: number;

  constructor(options: {
    instanceId: string;
    storage: SyncStorage;
    pubsub: PubSubAdapter;
    compactionFrameThreshold: number;
    compactionByteThreshold: number;
  }) {
    this.instanceId = options.instanceId;
    this.storage = options.storage;
    this.pubsub = options.pubsub;
    this.compactionFrameThreshold = options.compactionFrameThreshold;
    this.compactionByteThreshold = options.compactionByteThreshold;
  }

  async getOrCreate(boardId: string): Promise<BoardRoom> {
    let room = this.rooms.get(boardId);
    if (!room) {
      room = new BoardRoom({
        boardId,
        instanceId: this.instanceId,
        storage: this.storage,
        pubsub: this.pubsub,
        compactionFrameThreshold: this.compactionFrameThreshold,
        compactionByteThreshold: this.compactionByteThreshold,
      });
      this.rooms.set(boardId, room);
    }
    await room.ensureInitialized();
    return room;
  }

  getStats(): { roomCount: number; clientCount: number } {
    let clientCount = 0;
    for (const room of this.rooms.values()) {
      clientCount += room.clients.size;
    }
    return { roomCount: this.rooms.size, clientCount };
  }

  async closeAll(): Promise<void> {
    const rooms = Array.from(this.rooms.values());
    this.rooms.clear();
    await Promise.allSettled(rooms.map((r) => r.destroy()));
  }
}
