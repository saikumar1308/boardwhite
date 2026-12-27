import { describe, expect, it } from 'vitest';
import { addObjectToDoc, getBoardObject, ORIGINS } from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('Horizontal scaling across 2 sync-server replicas via pub/sub', () => {
  it('replicates CRDT edits and live cursor awareness between replica 1 and replica 2', async () => {
    const stack = await startTestStack({ enableEvalHooks: true, twoSyncReplicas: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as {
        board_id: string;
        owner_token: string;
        editor_token: string;
      };

      const clientOnReplica1 = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.owner_token);
      const clientOnReplica2 = new TestWsClient(stack.sync2!.wsUrl, sess.board_id, sess.editor_token);
      try {
        await Promise.all([clientOnReplica1.connect(), clientOnReplica2.connect()]);

        addObjectToDoc(
          clientOnReplica1.doc,
          { id: 'cross-replica-1', type: 'sticky', x: 140, y: 220, w: 200, h: 120, text: 'From replica 1' },
          'owner',
          ORIGINS.LOCAL
        );

        await waitFor(() => getBoardObject(clientOnReplica2.doc, 'cross-replica-1')?.text === 'From replica 1');

        // Also test awareness/cursor fan-out across replicas
        clientOnReplica1.sendAwareness({
          user: { id: 'owner', name: 'Alice', color: '#2563EB', role: 'owner' },
          cursor: { x: 420, y: 310 },
          selectedIds: ['cross-replica-1'],
        });

        await waitFor(() => {
          const states = Array.from(clientOnReplica2.awareness.getStates().values()) as Array<{
            user?: { name: string };
            cursor?: { x: number; y: number };
          }>;
          return states.some((s) => s.user?.name === 'Alice' && s.cursor?.x === 420 && s.cursor?.y === 310);
        });
      } finally {
        clientOnReplica1.destroy();
        clientOnReplica2.destroy();
      }
    } finally {
      await stack.close();
    }
  });
});
