export interface ApiConfig {
  port: number;
  jwtSecret: string;
  internalSecret: string;
  enableEvalHooks: boolean;
  enableInlineAiWorker: boolean;
  databaseUrl?: string;
  redisUrl?: string;
  syncServerUrl: string;
  corsOrigin: string;
  aiProvider: 'mock' | 'openai' | 'anthropic';
}

export function loadConfig(): ApiConfig {
  const providerRaw = process.env.AI_PROVIDER ?? 'mock';
  const aiProvider =
    providerRaw === 'openai' || providerRaw === 'anthropic' ? providerRaw : 'mock';
  return {
    port: Number(process.env.PORT ?? 3001),
    jwtSecret: process.env.JWT_SECRET ?? 'dev-super-secret-change-me-in-production-32chars',
    internalSecret: process.env.INTERNAL_SERVICE_TOKEN ?? 'dev-internal-service-token-change-me',
    enableEvalHooks: process.env.ENABLE_EVAL_HOOKS === 'true',
    enableInlineAiWorker: process.env.ENABLE_INLINE_AI_WORKER === 'true',
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    syncServerUrl: process.env.SYNC_SERVER_URL ?? 'http://127.0.0.1:3002',
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
    aiProvider,
  };
}
