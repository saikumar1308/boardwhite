import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { MockAiProvider } from './providers/mock.js';
import { LlmAiProvider } from './providers/llm.js';
import type { AiProvider } from './providers/types.js';
import { createHttpAiBridges, processAiJob, type AiJobPayload } from './processor.js';

export const AI_QUEUE_NAME = 'mirro-ai';

export function createAiProvider(config = loadConfig()): AiProvider {
  if (config.provider === 'openai' && config.openaiApiKey) {
    return new LlmAiProvider('openai', config.openaiApiKey, config.openaiModel);
  }
  if (config.provider === 'anthropic' && config.anthropicApiKey) {
    return new LlmAiProvider('anthropic', config.anthropicApiKey, config.anthropicModel);
  }
  return new MockAiProvider();
}

export * from './processor.js';
export * from './providers/mock.js';
export * from './providers/types.js';

const isDirectEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectEntry) {
  const config = loadConfig();
  const provider = createAiProvider(config);
  const bridges = createHttpAiBridges(config.apiUrl, config.syncServerUrl, config.internalSecret);

  if (!config.redisUrl) {
    console.warn('[ai-worker] REDIS_URL not set; worker standing by without BullMQ connection.');
    setInterval(() => {}, 60_000);
  } else {
    const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
    const worker = new Worker<AiJobPayload>(
      AI_QUEUE_NAME,
      async (job) => {
        console.log(`[ai-worker] processing job ${job.data.jobId} (${job.data.type}) with ${provider.name}`);
        return processAiJob(job.data, provider, bridges);
      },
      { connection, concurrency: 4 }
    );

    worker.on('completed', (job) => {
      console.log(`[ai-worker] completed job ${job.id}`);
    });
    worker.on('failed', (job, err) => {
      console.error(`[ai-worker] failed job ${job?.id}:`, err.message);
    });

    console.log(`[ai-worker] started (provider=${provider.name}, queue=${AI_QUEUE_NAME})`);

    const shutdown = async () => {
      await worker.close();
      await connection.quit();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }
}
