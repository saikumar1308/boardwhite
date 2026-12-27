import { describe, expect, it } from 'vitest';
import {
  addObjectToDoc,
  docsObjectsEqual,
  getBoardObject,
  listBoardObjects,
  ORIGINS,
  patchObjectInDoc,
} from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('Multi-client convergence & offline reconnect merge', () => {
  it('converges 6 concurrent Yjs WebSocket clients cleanly', async () => {
    const stack = await startTestStack({ enableEvalHooks: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as { board_id: string; editor_token: string };

      const clients = Array.from({ length: 6 }, () => new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.editor_token));
      try {
        await Promise.all(clients.map((c) => c.connect()));

        // Each client creates 3 objects concurrently
        clients.forEach((client, idx) => {
          for (let j = 0; j < 3; j++) {
            addObjectToDoc(
              client.doc,
              {
                id: `c${idx}-obj${j}`,
                type: 'sticky',
                x: idx * 220,
                y: j * 140,
                w: 180,
                h: 110,
                text: `Client ${idx} Note ${j}`,
              },
              `client-${idx}`,
              ORIGINS.LOCAL
            );
          }
        });

        await waitFor(() => clients.every((c) => listBoardObjects(c.doc).length === 18), 5000);

        // Now all clients patch disjoint objects concurrently
        clients.forEach((client, idx) => {
          const targetIdx = (idx + 1) % clients.length;
          patchObjectInDoc(
            client.doc,
            `c${targetIdx}-obj0`,
            { text: `Reviewed by ${idx}`, x: idx * 100 + 50 },
            `client-${idx}`,
            ORIGINS.LOCAL
          );
        });

        await waitFor(() => {
          for (let i = 1; i < clients.length; i++) {
            if (!docsObjectsEqual(clients[0].doc, clients[i].doc)) return false;
          }
          return true;
        }, 5000);

        expect(listBoardObjects(clients[0].doc)).toHaveLength(18);
      } finally {
        clients.forEach((c) => c.destroy());
      }
    } finally {
      await stack.close();
    }
  });

  it('merges offline edits cleanly upon reconnect', async () => {
    const stack = await startTestStack({ enableEvalHooks: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as { board_id: string; editor_token: string; owner_token: string };

      const c1 = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.owner_token);
      const c2 = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.editor_token);
      try {
        await Promise.all([c1.connect(), c2.connect()]);

        addObjectToDoc(
          c1.doc,
          { id: 'shared-1', type: 'sticky', x: 10, y: 20, w: 200, h: 120, text: 'Base note' },
          'owner',
          ORIGINS.LOCAL
        );
        await waitFor(() => Boolean(getBoardObject(c2.doc, 'shared-1')));

        // c2 goes offline
        c2.disconnect();
        patchObjectInDoc(c2.doc, 'shared-1', { text: 'Offline text edit' }, 'editor', ORIGINS.LOCAL);
        addObjectToDoc(
          c2.doc,
          { id: 'offline-created', type: 'rect', x: 400, y: 200, w: 160, h: 80, text: 'Created offline' },
          'editor',
          ORIGINS.LOCAL
        );

        // Meanwhile c1 moves shared-1 online & adds another node
        patchObjectInDoc(c1.doc, 'shared-1', { x: 320, y: 240 }, 'owner', ORIGINS.LOCAL);
        addObjectToDoc(
          c1.doc,
          { id: 'online-created', type: 'ellipse', x: 60, y: 300, w: 140, h: 80, text: 'Created online' },
          'owner',
          ORIGINS.LOCAL
        );

        // c2 reconnects -> clean CRDT merge
        await c2.connect();

        await waitFor(() => docsObjectsEqual(c1.doc, c2.doc) && listBoardObjects(c1.doc).length === 3, 5000);
        const merged = getBoardObject(c1.doc, 'shared-1');
        expect(merged?.x).toBe(320);
        expect(merged?.y).toBe(240);
        expect(merged?.text).toBe('Offline text edit');
      } finally {
        c1.destroy();
        c2.destroy();
      }
    } finally {
      await stack.close();
    }
  });
});
