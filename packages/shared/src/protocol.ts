import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { CODE_TO_ORIGIN, ORIGIN_CODE, ORIGINS, type TransactionOrigin } from './origins.js';

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_AI_UPDATE = 2;
export const MSG_AUTH_ERROR = 3;
export const MSG_SERVER_EVENT = 4;

export interface ServerEventPayload {
  type:
    | 'snapshot_restored'
    | 'compacted'
    | 'notification_created'
    | 'ai_job_updated'
    | 'comment_created';
  boardId: string;
  data?: Record<string, unknown>;
  timestamp: number;
}

export function encodeAiUpdateFrame(update: Uint8Array, origin: TransactionOrigin = ORIGINS.AI_WORKER): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_AI_UPDATE);
  encoding.writeUint8(encoder, ORIGIN_CODE[origin] ?? ORIGIN_CODE[ORIGINS.AI_WORKER]);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function decodeAiUpdateFrame(data: Uint8Array): { origin: TransactionOrigin; update: Uint8Array } {
  const decoder = decoding.createDecoder(data);
  decoding.readVarUint(decoder); // MSG_AI_UPDATE
  const code = decoding.readUint8(decoder);
  const update = decoding.readVarUint8Array(decoder);
  return {
    origin: CODE_TO_ORIGIN[code] ?? ORIGINS.AI_WORKER,
    update,
  };
}

export function encodeAuthErrorFrame(code: string, message: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_AUTH_ERROR);
  encoding.writeVarString(encoder, JSON.stringify({ code, message }));
  return encoding.toUint8Array(encoder);
}

export function encodeServerEventFrame(event: ServerEventPayload): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SERVER_EVENT);
  encoding.writeVarString(encoder, JSON.stringify(event));
  return encoding.toUint8Array(encoder);
}

/**
 * Redis pub/sub envelope for cross-instance sync-server replication.
 * Format: [originByte: u8][instanceId: varString][update: varUint8Array]
 */
export function encodePubSubSync(
  instanceId: string,
  origin: TransactionOrigin,
  update: Uint8Array
): Buffer {
  const encoder = encoding.createEncoder();
  encoding.writeUint8(encoder, ORIGIN_CODE[origin] ?? ORIGIN_CODE[ORIGINS.REMOTE]);
  encoding.writeVarString(encoder, instanceId);
  encoding.writeVarUint8Array(encoder, update);
  return Buffer.from(encoding.toUint8Array(encoder));
}

export function decodePubSubSync(buf: Buffer | Uint8Array): {
  origin: TransactionOrigin;
  instanceId: string;
  update: Uint8Array;
} {
  const decoder = decoding.createDecoder(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  const originCode = decoding.readUint8(decoder);
  const instanceId = decoding.readVarString(decoder);
  const update = decoding.readVarUint8Array(decoder);
  return {
    origin: CODE_TO_ORIGIN[originCode] ?? ORIGINS.REMOTE,
    instanceId,
    update,
  };
}

export function encodePubSubAwareness(instanceId: string, awarenessUpdate: Uint8Array): Buffer {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, instanceId);
  encoding.writeVarUint8Array(encoder, awarenessUpdate);
  return Buffer.from(encoding.toUint8Array(encoder));
}

export function decodePubSubAwareness(buf: Buffer | Uint8Array): {
  instanceId: string;
  awarenessUpdate: Uint8Array;
} {
  const decoder = decoding.createDecoder(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  const instanceId = decoding.readVarString(decoder);
  const awarenessUpdate = decoding.readVarUint8Array(decoder);
  return { instanceId, awarenessUpdate };
}

export const REDIS_CHANNELS = {
  sync: (boardId: string) => `mirro:sync:${boardId}`,
  awareness: (boardId: string) => `mirro:awareness:${boardId}`,
  events: (boardId: string) => `mirro:events:${boardId}`,
};
