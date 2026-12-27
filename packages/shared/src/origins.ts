export const ORIGINS = {
  LOCAL: 'local',
  REMOTE: 'remote',
  REST_API: 'rest-api',
  AI_WORKER: 'ai-worker',
  AI_UNDO: 'ai-worker-undo',
  RESTORE: 'restore',
  INDEXEDDB: 'indexeddb',
  HYDRATE: 'hydrate',
} as const;

export type TransactionOrigin = (typeof ORIGINS)[keyof typeof ORIGINS];

export const ORIGIN_CODE: Record<TransactionOrigin, number> = {
  [ORIGINS.LOCAL]: 0,
  [ORIGINS.REMOTE]: 1,
  [ORIGINS.REST_API]: 2,
  [ORIGINS.AI_WORKER]: 3,
  [ORIGINS.AI_UNDO]: 4,
  [ORIGINS.RESTORE]: 5,
  [ORIGINS.INDEXEDDB]: 6,
  [ORIGINS.HYDRATE]: 7,
};

export const CODE_TO_ORIGIN: Record<number, TransactionOrigin> = {
  0: ORIGINS.LOCAL,
  1: ORIGINS.REMOTE,
  2: ORIGINS.REST_API,
  3: ORIGINS.AI_WORKER,
  4: ORIGINS.AI_UNDO,
  5: ORIGINS.RESTORE,
  6: ORIGINS.INDEXEDDB,
  7: ORIGINS.HYDRATE,
};

export function isAiOrigin(origin: unknown): boolean {
  return origin === ORIGINS.AI_WORKER || origin === ORIGINS.AI_UNDO;
}
