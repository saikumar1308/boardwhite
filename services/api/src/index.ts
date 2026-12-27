import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { fileURLToPath } from 'node:url';
import {
  createAiProvider,
  createHttpAiBridges,
  processAiJob,
} from '@mirro/ai-worker';
import { loadConfig, type ApiConfig } from './config.js';
import { InMemoryApiRepository, PostgresApiRepository, type ApiRepository } from './db/repository.js';
import { SyncClient } from './clients/syncClient.js';
import { BullMqAiJobQueue, LocalCallbackAiJobQueue, type AiJobQueue } from './clients/queue.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerWorkspaceAndBoardRoutes } from './routes/boards.js';
import { registerObjectRoutes } from './routes/objects.js';
import { registerCommentRoutes } from './routes/comments.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerEvalRoutes } from './routes/eval.js';

export interface ApiServerInstance {
  app: FastifyInstance;
  repo: ApiRepository;
  syncClient: SyncClient;
  queue: AiJobQueue;
  port: number;
  url: string;
  close(): Promise<void>;
}

export interface CreateApiServerOptions {
  config?: Partial<ApiConfig>;
  repo?: ApiRepository;
  queue?: AiJobQueue;
}

export async function createApiServer(options: CreateApiServerOptions = {}): Promise<ApiServerInstance> {
  const config: ApiConfig = { ...loadConfig(), ...options.config };

  const repo: ApiRepository =
    options.repo ??
    (config.databaseUrl ? new PostgresApiRepository(config.databaseUrl) : new InMemoryApiRepository());

  await repo.migrate();

  const syncClient = new SyncClient(config.syncServerUrl, config.internalSecret);

  let selfBaseUrl = `http://127.0.0.1:${config.port}`;

  const queue: AiJobQueue =
    options.queue ??
    (config.enableInlineAiWorker
      ? new LocalCallbackAiJobQueue(async (job) => {
          const provider = createAiProvider();
          const bridges = createHttpAiBridges(
            selfBaseUrl,
            config.syncServerUrl,
            config.internalSecret
          );
          await processAiJob(
            {
              jobId: job.id,
              boardId: job.boardId,
              type: job.type,
              requestedBy: job.requestedBy,
              input: job.input as {
                prompt?: string;
                selectedObjectIds?: string[];
                transcript?: string;
              },
            },
            provider,
            bridges
          );
        })
      : config.redisUrl
        ? new BullMqAiJobQueue(config.redisUrl)
        : new LocalCallbackAiJobQueue());

  const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(','),
    credentials: true,
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'api',
    dbMode: repo.mode,
    queueMode: queue.mode,
    inlineAiWorker: config.enableInlineAiWorker,
    evalHooksEnabled: config.enableEvalHooks,
    aiProvider: config.aiProvider,
  }));

  registerAuthRoutes(app, repo, config.jwtSecret);
  registerWorkspaceAndBoardRoutes(app, repo, syncClient, config.jwtSecret);
  registerObjectRoutes(app, repo, syncClient, config.jwtSecret);
  registerCommentRoutes(app, repo, syncClient, config.jwtSecret);
  registerAiRoutes(app, repo, syncClient, queue, config.jwtSecret, config.internalSecret);
  registerEvalRoutes(app, repo, config.jwtSecret, config.enableEvalHooks);

  const address = await app.listen({ port: config.port, host: '0.0.0.0' });
  const addrInfo = app.server.address();
  const actualPort = typeof addrInfo === 'object' && addrInfo ? addrInfo.port : config.port;
  selfBaseUrl = `http://127.0.0.1:${actualPort}`;

  return {
    app,
    repo,
    syncClient,
    queue,
    port: actualPort,
    url: address.includes('0.0.0.0') ? `http://127.0.0.1:${actualPort}` : address,
    async close() {
      await app.close();
      await queue.close();
      if (!options.repo) {
        await repo.close();
      }
    },
  };
}

export * from './db/repository.js';
export * from './clients/queue.js';
export * from './clients/syncClient.js';
export * from './auth.js';

const isDirectEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectEntry) {
  createApiServer()
    .then((instance) => {
      console.log(
        `[api] listening on ${instance.url} (db=${instance.repo.mode}, queue=${instance.queue.mode}, evalHooks=${process.env.ENABLE_EVAL_HOOKS === 'true'})`
      );
      const shutdown = async () => {
        await instance.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[api] Fatal startup error:', err);
      process.exit(1);
    });
}
