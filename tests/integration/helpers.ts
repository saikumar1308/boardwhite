import WebSocket from 'ws';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
  MSG_AI_UPDATE,
  MSG_AUTH_ERROR,
  MSG_AWARENESS,
  MSG_SYNC,
  ORIGINS,
  createBoardDoc,
  createLocalUndoManager,
  decodeAiUpdateFrame,
} from '../../packages/shared/src/index.js';
import {
  createSyncServer,
  InMemoryPubSubBroker,
  InMemorySyncStorage,
  type SyncServerInstance,
} from '../../services/sync-server/src/index.js';
import {
  createApiServer,
  InMemoryApiRepository,
  LocalCallbackAiJobQueue,
  type ApiServerInstance,
} from '../../services/api/src/index.js';
import {
  MockAiProvider,
  createHttpAiBridges,
  processAiJob,
} from '../../services/ai-worker/src/index.js';

export const TEST_JWT_SECRET = 'test-jwt-secret-0123456789abcdef';
export const TEST_INTERNAL_SECRET = 'test-internal-secret-0123456789abcdef';

export interface TestStack {
  sync: SyncServerInstance;
  sync2?: SyncServerInstance;
  api: ApiServerInstance;
  broker: InMemoryPubSubBroker;
  syncStorage: InMemorySyncStorage;
  apiRepo: InMemoryApiRepository;
  close(): Promise<void>;
}

export async function startTestStack(options: {
  enableEvalHooks?: boolean;
  twoSyncReplicas?: boolean;
  compactionFrameThreshold?: number;
  withAiWorker?: boolean;
} = {}): Promise<TestStack> {
  const broker = new InMemoryPubSubBroker();
  const syncStorage = new InMemorySyncStorage();
  const apiRepo = new InMemoryApiRepository();

  const sync = await createSyncServer({
    config: {
      port: 0,
      instanceId: 'test-sync-1',
      jwtSecret: TEST_JWT_SECRET,
      internalSecret: TEST_INTERNAL_SECRET,
      compactionFrameThreshold: options.compactionFrameThreshold ?? 50,
    },
    storage: syncStorage,
    pubsub: broker.createAdapter(),
  });

  let sync2: SyncServerInstance | undefined;
  if (options.twoSyncReplicas) {
    sync2 = await createSyncServer({
      config: {
        port: 0,
        instanceId: 'test-sync-2',
        jwtSecret: TEST_JWT_SECRET,
        internalSecret: TEST_INTERNAL_SECRET,
        compactionFrameThreshold: options.compactionFrameThreshold ?? 50,
      },
      storage: syncStorage,
      pubsub: broker.createAdapter(),
    });
  }

  let apiRef!: ApiServerInstance;
  const queue = options.withAiWorker
    ? new LocalCallbackAiJobQueue(async (job) => {
        const provider = new MockAiProvider();
        const bridges = createHttpAiBridges(apiRef.url, sync.url, TEST_INTERNAL_SECRET);
        await processAiJob(
          {
            jobId: job.id,
            boardId: job.boardId,
            type: job.type,
            requestedBy: job.requestedBy,
            input: job.input as { prompt?: string; selectedObjectIds?: string[]; transcript?: string },
          },
          provider,
          bridges
        );
      })
    : new LocalCallbackAiJobQueue();

  const api = await createApiServer({
    config: {
      port: 0,
      jwtSecret: TEST_JWT_SECRET,
      internalSecret: TEST_INTERNAL_SECRET,
      enableEvalHooks: options.enableEvalHooks ?? true,
      syncServerUrl: sync.url,
    },
    repo: apiRepo,
    queue,
  });
  apiRef = api;

  return {
    sync,
    sync2,
    api,
    broker,
    syncStorage,
    apiRepo,
    async close() {
      await api.close();
      await sync.close();
      await sync2?.close();
    },
  };
}

export class TestWsClient {
  readonly doc: Y.Doc;
  readonly undoManager: Y.UndoManager;
  readonly awareness: awarenessProtocol.Awareness;
  ws: WebSocket | null = null;
  authErrors: Array<{ code: string; message: string }> = [];

  private wsBaseUrl: string;
  private boardId: string;
  private token: string;

  constructor(wsBaseUrl: string, boardId: string, token: string) {
    this.wsBaseUrl = wsBaseUrl;
    this.boardId = boardId;
    this.token = token;
    this.doc = createBoardDoc();
    this.undoManager = createLocalUndoManager(this.doc);
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    this.doc.on('update', (update, origin) => {
      if (origin !== ORIGINS.LOCAL && origin !== this.undoManager) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.ws.send(encoding.toUint8Array(enc));
    });
  }

  async connect(): Promise<void> {
    const url = `${this.wsBaseUrl}/ws?boardId=${encodeURIComponent(this.boardId)}&token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    // Register message handler BEFORE waiting for open so server's initial SyncStep1 is never missed
    ws.on('message', (data: Buffer) => {
      const bytes = new Uint8Array(data);
      const dec = decoding.createDecoder(bytes);
      const msgType = decoding.readVarUint(dec);
      if (msgType === MSG_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(dec, enc, this.doc, ORIGINS.REMOTE);
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(enc));
        }
      } else if (msgType === MSG_AWARENESS) {
        const upd = decoding.readVarUint8Array(dec);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, upd, ORIGINS.REMOTE);
      } else if (msgType === MSG_AI_UPDATE) {
        const { origin, update } = decodeAiUpdateFrame(bytes);
        Y.applyUpdate(this.doc, update, origin);
      } else if (msgType === MSG_AUTH_ERROR) {
        const err = JSON.parse(decoding.readVarString(dec)) as { code: string; message: string };
        this.authErrors.push(err);
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    // Send SyncStep1 so server pushes any missed remote updates to this client
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    ws.send(encoding.toUint8Array(enc));
    await wait(60);
  }

  sendAwareness(state: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.awareness.setLocalState(state);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      enc,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])
    );
    this.ws.send(encoding.toUint8Array(enc));
  }

  disconnect(): void {
    this.ws?.close();
    this.ws = null;
  }

  destroy(): void {
    this.disconnect();
    this.undoManager.destroy();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await wait(25);
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}
