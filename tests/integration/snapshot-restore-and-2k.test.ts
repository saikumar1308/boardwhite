import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import RBush from 'rbush';
import {
  createBoardDoc,
  generateBenchmarkObjects,
  getBoardObject,
  listBoardObjects,
  ORIGINS,
} from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('Snapshot compaction, compensating restore & 2,000-object benchmark', () => {
  it('compacts incremental frames and restores an earlier version while converging live peers', async () => {
    const stack = await startTestStack({ enableEvalHooks: true, compactionFrameThreshold: 5 });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as { board_id: string; owner_token: string; editor_token: string };

      // Create initial objects
      const r1 = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
        body: JSON.stringify({ type: 'sticky', x: 50, y: 50, w: 180, h: 120, text: 'Version 1' }),
      });
      const { id: firstId } = (await r1.json()) as { id: string };

      // Save explicit v1 checkpoint
      const snapRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
        body: JSON.stringify({ label: 'v1 baseline' }),
      });
      const { snapshot: v1 } = (await snapRes.json()) as { snapshot: { id: string } };

      const livePeer = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.editor_token);
      try {
        await livePeer.connect();
        await waitFor(() => Boolean(getBoardObject(livePeer.doc, firstId)));

        // Apply enough edits to trigger automatic compaction too
        for (let i = 0; i < 6; i++) {
          await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.editor_token}` },
            body: JSON.stringify({ type: 'rect', x: i * 100, y: 200, w: 90, h: 60, text: `Added ${i}` }),
          });
        }
        await waitFor(() => listBoardObjects(livePeer.doc).length === 7);

        // Restore v1 via compensating CRDT transaction
        const restoreRes = await fetch(
          `${stack.api.url}/api/boards/${sess.board_id}/versions/${v1.id}/restore`,
          { method: 'POST', headers: { Authorization: `Bearer ${sess.owner_token}` } }
        );
        expect(restoreRes.status).toBe(200);

        await waitFor(() => listBoardObjects(livePeer.doc).length === 1);
        expect(getBoardObject(livePeer.doc, firstId)?.text).toBe('Version 1');
      } finally {
        livePeer.destroy();
      }
    } finally {
      await stack.close();
    }
  });

  it('loads a 2,000-object compacted board via binary snapshot + rbush index in under 2 seconds', async () => {
    const stack = await startTestStack({ enableEvalHooks: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as { board_id: string; owner_token: string };

      const objects = generateBenchmarkObjects(2000);
      const seedRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/seed-benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
        body: JSON.stringify({ count: objects.length }),
      });
      expect(seedRes.status).toBe(200);

      const start = performance.now();
      const binRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/snapshot.bin`, {
        headers: { Authorization: `Bearer ${sess.owner_token}` },
      });
      expect(binRes.status).toBe(200);
      const bytes = new Uint8Array(await binRes.arrayBuffer());

      const clientDoc = createBoardDoc();
      Y.applyUpdate(clientDoc, bytes, ORIGINS.HYDRATE);
      const loaded = listBoardObjects(clientDoc);

      const tree = new RBush<{ minX: number; minY: number; maxX: number; maxY: number; id: string }>();
      tree.load(loaded.map((o) => ({ minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h, id: o.id })));
      const visible = tree.search({ minX: 0, minY: 0, maxX: 1400, maxY: 900 });

      const elapsedMs = performance.now() - start;
      expect(loaded).toHaveLength(2000);
      expect(visible.length).toBeGreaterThan(0);
      expect(visible.length).toBeLessThan(2000);
      expect(elapsedMs).toBeLessThan(2000);
      clientDoc.destroy();
    } finally {
      await stack.close();
    }
  });
});
