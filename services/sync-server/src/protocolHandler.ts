import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
  MSG_AWARENESS,
  MSG_SYNC,
  ORIGINS,
  canWriteObjects,
  encodeAuthErrorFrame,
} from '@mirro/shared';
import type { BoardRoom, ConnectedClient } from './room.js';

export function sendInitialSyncState(room: BoardRoom, client: ConnectedClient): void {
  const syncEncoder = encoding.createEncoder();
  encoding.writeVarUint(syncEncoder, MSG_SYNC);
  syncProtocol.writeSyncStep1(syncEncoder, room.doc);
  client.ws.send(encoding.toUint8Array(syncEncoder), { binary: true });

  const awarenessStates = room.awareness.getStates();
  if (awarenessStates.size > 0) {
    const awEncoder = encoding.createEncoder();
    encoding.writeVarUint(awEncoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      awEncoder,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys()))
    );
    client.ws.send(encoding.toUint8Array(awEncoder), { binary: true });
  }
}

export function handleClientMessage(room: BoardRoom, client: ConnectedClient, rawData: Uint8Array): void {
  try {
    const decoder = decoding.createDecoder(rawData);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MSG_SYNC) {
      // Peek sync message subtype to enforce RBAC strictly on mutations
      const posBefore = decoder.pos;
      const syncSubType = decoding.readVarUint(decoder);
      decoder.pos = posBefore;

      const isWriteAttempt =
        syncSubType === syncProtocol.messageYjsSyncStep2 ||
        syncSubType === syncProtocol.messageYjsUpdate;

      if (isWriteAttempt && !canWriteObjects(client.role)) {
        client.ws.send(
          encodeAuthErrorFrame('FORBIDDEN_WRITE', `Role '${client.role}' has read-only canvas access`),
          { binary: true }
        );
        return;
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, {
        origin: ORIGINS.REMOTE,
        ws: client.ws,
        userId: client.userId,
      });
      if (encoding.length(encoder) > 1) {
        client.ws.send(encoding.toUint8Array(encoder), { binary: true });
      }
      return;
    }

    if (messageType === MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(decoder);
      // Track which awareness client IDs belong to this socket so disconnect cleans them up
      const awDecoder = decoding.createDecoder(update);
      const len = decoding.readVarUint(awDecoder);
      for (let i = 0; i < len; i++) {
        const clientId = decoding.readVarUint(awDecoder);
        decoding.readVarUint(awDecoder); // clock
        const stateStr = decoding.readVarString(awDecoder);
        if (stateStr === 'null') {
          client.awarenessClientIds.delete(clientId);
        } else {
          client.awarenessClientIds.add(clientId);
        }
      }
      awarenessProtocol.applyAwarenessUpdate(room.awareness, update, client.ws);
      return;
    }
  } catch (err) {
    console.error(`[sync-server] Error handling WS message for ${client.userId}:`, err);
  }
}
