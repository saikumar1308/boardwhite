import { randomUUID } from 'node:crypto';

export interface SyncServerConfig {
  port: number;
  instanceId: string;
  jwtSecret: string;
  internalSecret: string;
  databaseUrl?: string;
  redisUrl?: string;
  storageDriver: 'fs' | 's3';
  storageFsDir: string;
  s3Endpoint?: string;
  s3Region?: string;
  s3Bucket?: string;
  s3AccessKey?: string;
  s3SecretKey?: string;
  compactionFrameThreshold: number;
  compactionByteThreshold: number;
  corsOrigin: string;
}

export function loadConfig(): SyncServerConfig {
  return {
    port: Number(process.env.SYNC_PORT ?? process.env.PORT ?? 3002),
    instanceId: process.env.INSTANCE_ID ?? `sync-${randomUUID().slice(0, 8)}`,
    jwtSecret: process.env.JWT_SECRET ?? 'dev-super-secret-change-me-in-production-32chars',
    internalSecret: process.env.INTERNAL_SERVICE_TOKEN ?? 'dev-internal-service-token-change-me',
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    storageDriver: (process.env.STORAGE_DRIVER === 's3' ? 's3' : 'fs'),
    storageFsDir: process.env.STORAGE_FS_DIR ?? './data/blobs',
    s3Endpoint: process.env.S3_ENDPOINT,
    s3Region: process.env.S3_REGION ?? 'us-east-1',
    s3Bucket: process.env.S3_BUCKET ?? 'mirro-snapshots',
    s3AccessKey: process.env.S3_ACCESS_KEY,
    s3SecretKey: process.env.S3_SECRET_KEY,
    compactionFrameThreshold: Number(process.env.COMPACTION_FRAME_THRESHOLD ?? 50),
    compactionByteThreshold: Number(process.env.COMPACTION_BYTE_THRESHOLD ?? 262144),
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
  };
}
