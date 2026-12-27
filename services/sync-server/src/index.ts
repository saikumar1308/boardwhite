import { createServer, type IncomingMessage, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { encodeAuthErrorFrame, type Role } from '@mirro/shared';
import { loadConfig, type SyncServerConfig } from './config.js';
import { verifyJwt } from './auth.js';
import { InMemoryPubSubBroker, RedisPubSubAdapter, type PubSubAdapter } from './redisAdapter.js';
import { BlobStore, InMemorySyncStorage, PostgresSyncStorage, type SyncStorage } from './storage.js';
import { RoomManager, type ConnectedClient } from './room.js';
import { handleClientMessage, sendInitialSyncState } from './protocolHandler.js';
import { handleInternalRequest } from './internalRoutes.js';

export interface SyncServerInstance {
  server: Server;
  wss: WebSocketServer;
  rooms: RoomManager;
  storage: SyncStorage;
  pubsub: PubSubAdapter;
  port: number;
  url: string;
  wsUrl: string;
  instanceId: string;
  close(): Promise<void>;
}

export interface CreateSyncServerOptions {
  config?: Partial<SyncServerConfig>;
  storage?: SyncStorage;
  pubsub?: PubSubAdapter;
}

export async function createSyncServer(options: CreateSyncServerOptions = {}): Promise<SyncServerInstance> {
  const config: SyncServerConfig = { ...loadConfig(), ...options.config };

  const storage: SyncStorage =
    options.storage ??
    (config.databaseUrl
      ? new PostgresSyncStorage(config.databaseUrl, new BlobStore(config))
      : new InMemorySyncStorage());

  const pubsub: PubSubAdapter =
    options.pubsub ??
    (config.redisUrl ? new RedisPubSubAdapter(config.redisUrl) : new InMemoryPubSubBroker().createAdapter());

  const rooms = new RoomManager({
    instanceId: config.instanceId,
    storage,
    pubsub,
    compactionFrameThreshold: config.compactionFrameThreshold,
    compactionByteThreshold: config.compactionByteThreshold,
  });

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (url.pathname === '/health') {
        const stats = rooms.getStats();
        const body = JSON.stringify({
          status: 'ok',
          service: 'sync-server',
          instanceId: config.instanceId,
          storageMode: storage.mode,
          pubsubMode: pubsub.mode,
          ...stats,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }

      const handled = await handleInternalRequest(req, res, url, rooms, storage, config.internalSecret);
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    } catch (err) {
      console.error('[sync-server] HTTP error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      }
    }
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req: IncomingMessage, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (!url.pathname.startsWith('/ws')) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const pathMatch = url.pathname.match(/^\/ws\/([^/]+)$/);
      const boardId = url.searchParams.get('boardId') ?? (pathMatch ? decodeURIComponent(pathMatch[1]) : null);
      const token =
        url.searchParams.get('token') ??
        (req.headers.authorization?.startsWith('Bearer ')
          ? req.headers.authorization.slice(7)
          : null);

      if (!boardId || !token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const payload = verifyJwt(token, config.jwtSecret);
      if (!payload) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      // Check embedded board-scoped role (used by eval/share tokens) or storage membership
      let role: Role | null = payload.boardRoles?.[boardId] ?? null;
      if (!role) {
        role = await storage.resolveBoardRole(boardId, payload.sub);
      }

      if (!role) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        wss.emit('connection', ws, { boardId, payload, role });
      });
    } catch (err) {
      console.error('[sync-server] Upgrade error:', err);
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on(
    'connection',
    async (
      ws: WebSocket,
      ctx: { boardId: string; payload: NonNullable<ReturnType<typeof verifyJwt>>; role: Role }
    ) => {
      // Buffer any messages that arrive while the board room finishes hydrating
      const earlyMessages: Uint8Array[] = [];
      let readyHandler: ((bytes: Uint8Array) => void) | null = null;
      const toBytes = (data: Buffer | ArrayBuffer | Buffer[]): Uint8Array =>
        data instanceof Buffer
          ? new Uint8Array(data)
          : Array.isArray(data)
            ? new Uint8Array(Buffer.concat(data))
            : new Uint8Array(data);

      ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
        const bytes = toBytes(data);
        if (readyHandler) {
          readyHandler(bytes);
        } else {
          earlyMessages.push(bytes);
        }
      });

      try {
        const room = await rooms.getOrCreate(ctx.boardId);
        const client: ConnectedClient = {
          ws,
          userId: ctx.payload.sub,
          displayName: ctx.payload.displayName,
          avatarColor: ctx.payload.avatarColor,
          role: ctx.role,
          awarenessClientIds: new Set(),
        };
        room.clients.add(client);
        sendInitialSyncState(room, client);

        readyHandler = (bytes: Uint8Array) => handleClientMessage(room, client, bytes);
        for (const buffered of earlyMessages) {
          readyHandler(buffered);
        }
        earlyMessages.length = 0;

        ws.on('close', () => {
          room.removeClient(client);
        });

        ws.on('error', () => {
          room.removeClient(client);
        });
      } catch (err) {
        console.error('[sync-server] Connection setup failed:', err);
        ws.send(encodeAuthErrorFrame('INTERNAL_ERROR', 'Failed to join board room'), { binary: true });
        ws.close();
      }
    }
  );

  await new Promise<void>((resolve) => {
    server.listen(config.port, '0.0.0.0', () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;

  return {
    server,
    wss,
    rooms,
    storage,
    pubsub,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    wsUrl: `ws://127.0.0.1:${actualPort}`,
    instanceId: config.instanceId,
    async close() {
      for (const client of wss.clients) {
        client.close();
      }
      wss.close();
      await rooms.closeAll();
      await pubsub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (!options.storage) {
        await storage.close();
      }
    },
  };
}

export * from './storage.js';
export * from './redisAdapter.js';
export * from './room.js';
export * from './auth.js';

const isDirectEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectEntry) {
  createSyncServer()
    .then((instance) => {
      console.log(
        `[sync-server] listening on ${instance.url} (instance=${instance.instanceId}, storage=${instance.storage.mode}, pubsub=${instance.pubsub.mode})`
      );
      const shutdown = async () => {
        await instance.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[sync-server] Fatal startup error:', err);
      process.exit(1);
    });
}
