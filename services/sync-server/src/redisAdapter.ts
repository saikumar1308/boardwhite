import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export type PubSubHandler = (channel: string, payload: Buffer) => void;

export interface PubSubAdapter {
  mode: 'redis' | 'memory';
  subscribe(channel: string, handler: PubSubHandler): Promise<void>;
  unsubscribe(channel: string, handler?: PubSubHandler): Promise<void>;
  publish(channel: string, payload: Buffer): Promise<void>;
  close(): Promise<void>;
}

/**
 * In-memory pub/sub broker for local multi-instance scaling tests without Redis.
 */
export class InMemoryPubSubBroker {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  createAdapter(): PubSubAdapter {
    const bound = new Map<string, Set<(payload: Buffer) => void>>();

    return {
      mode: 'memory',
      subscribe: async (channel, handler) => {
        const listener = (payload: Buffer) => handler(channel, payload);
        if (!bound.has(channel)) bound.set(channel, new Set());
        bound.get(channel)!.add(listener);
        this.emitter.on(channel, listener);
      },
      unsubscribe: async (channel) => {
        const set = bound.get(channel);
        if (!set) return;
        for (const listener of set) {
          this.emitter.off(channel, listener);
        }
        bound.delete(channel);
      },
      publish: async (channel, payload) => {
        // Asynchronous delivery mirrors real Redis pub/sub semantics
        queueMicrotask(() => {
          this.emitter.emit(channel, payload);
        });
      },
      close: async () => {
        for (const [channel, set] of bound.entries()) {
          for (const listener of set) {
            this.emitter.off(channel, listener);
          }
        }
        bound.clear();
      },
    };
  }
}

/**
 * Production Redis pub/sub adapter using dedicated publisher and subscriber connections.
 */
export class RedisPubSubAdapter implements PubSubAdapter {
  mode: 'redis' = 'redis';
  private pub: Redis;
  private sub: Redis;
  private handlers = new Map<string, Set<PubSubHandler>>();

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });

    this.sub.on('messageBuffer', (channelBuf, messageBuf) => {
      const channel = channelBuf.toString('utf8');
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const handler of set) {
        handler(channel, messageBuf);
      }
    });
  }

  async subscribe(channel: string, handler: PubSubHandler): Promise<void> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      await this.sub.subscribe(channel);
    }
    set.add(handler);
  }

  async unsubscribe(channel: string, handler?: PubSubHandler): Promise<void> {
    const set = this.handlers.get(channel);
    if (!set) return;
    if (handler) {
      set.delete(handler);
    } else {
      set.clear();
    }
    if (set.size === 0) {
      this.handlers.delete(channel);
      await this.sub.unsubscribe(channel);
    }
  }

  async publish(channel: string, payload: Buffer): Promise<void> {
    await this.pub.publish(channel, payload);
  }

  async close(): Promise<void> {
    this.handlers.clear();
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
