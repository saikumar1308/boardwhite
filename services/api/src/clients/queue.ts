import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { AiJobRecord } from '@mirro/shared';

export const AI_QUEUE_NAME = 'mirro-ai';

export interface AiJobQueue {
  mode: 'bullmq' | 'local';
  enqueue(job: AiJobRecord): Promise<void>;
  close(): Promise<void>;
}

export class BullMqAiJobQueue implements AiJobQueue {
  mode: 'bullmq' = 'bullmq';
  private connection: Redis;
  private queue: Queue;

  constructor(redisUrl: string) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queue = new Queue(AI_QUEUE_NAME, { connection: this.connection });
  }

  async enqueue(job: AiJobRecord): Promise<void> {
    await this.queue.add(job.type, {
      jobId: job.id,
      boardId: job.boardId,
      type: job.type,
      requestedBy: job.requestedBy,
      input: job.input,
    }, {
      jobId: job.id,
      attempts: 2,
      backoff: { type: 'exponential', delay: 500 },
      removeOnComplete: 200,
      removeOnFail: 200,
    });
  }

  async close(): Promise<void> {
    await this.queue.close();
    await this.connection.quit();
  }
}

export class LocalCallbackAiJobQueue implements AiJobQueue {
  mode: 'local' = 'local';
  private handler?: (job: AiJobRecord) => Promise<void>;

  constructor(handler?: (job: AiJobRecord) => Promise<void>) {
    this.handler = handler;
  }

  async enqueue(job: AiJobRecord): Promise<void> {
    if (this.handler) {
      queueMicrotask(() => {
        void this.handler!(job);
      });
    }
  }

  async close(): Promise<void> {}
}
