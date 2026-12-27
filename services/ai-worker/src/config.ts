export interface AiWorkerConfig {
  provider: 'mock' | 'openai' | 'anthropic';
  redisUrl?: string;
  apiUrl: string;
  syncServerUrl: string;
  internalSecret: string;
  openaiApiKey?: string;
  openaiModel: string;
  anthropicApiKey?: string;
  anthropicModel: string;
}

export function loadConfig(): AiWorkerConfig {
  const requested = process.env.AI_PROVIDER ?? 'mock';
  const openaiApiKey = process.env.OPENAI_API_KEY || undefined;
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY || undefined;

  let provider: 'mock' | 'openai' | 'anthropic' = 'mock';
  if (requested === 'openai' && openaiApiKey) provider = 'openai';
  else if (requested === 'anthropic' && anthropicApiKey) provider = 'anthropic';

  return {
    provider,
    redisUrl: process.env.REDIS_URL,
    apiUrl: process.env.API_INTERNAL_URL ?? process.env.API_PUBLIC_URL ?? 'http://127.0.0.1:3001',
    syncServerUrl: process.env.SYNC_SERVER_URL ?? 'http://127.0.0.1:3002',
    internalSecret: process.env.INTERNAL_SERVICE_TOKEN ?? 'dev-internal-service-token-change-me',
    openaiApiKey,
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    anthropicApiKey,
    anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-20241022',
  };
}
