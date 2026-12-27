import { describe, expect, it } from 'vitest';
import { getBoardObject, ORIGINS, patchObjectInDoc } from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('REST -> CRDT bridge & concurrent WS convergence', () => {
  it('merges concurrent REST PATCH (x,y) and WebSocket Y.Map edit (text) with zero lost updates', async () => {
    const stack = await startTestStack({ enableEvalHooks: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as {
        board_id: string;
        owner_token: string;
        editor_token: string;
      };

      const createRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
        body: JSON.stringify({ type: 'sticky', x: 50, y: 60, w: 200, h: 120, text: 'Initial' }),
      });
      const { id } = (await createRes.json()) as { id: string };

      const browser = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.editor_token);
      try {
        await browser.connect();
        await waitFor(() => Boolean(getBoardObject(browser.doc, id)));

        // Fire disjoint updates simultaneously: REST moves x,y while WS updates text
        const restPromise = fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ x: 512, y: 384 }),
        });
        patchObjectInDoc(browser.doc, id, { text: 'Updated live over WS' }, 'editor', ORIGINS.LOCAL);
        const restRes = await restPromise;
        expect(restRes.status).toBe(200);

        await waitFor(() => {
          const obj = getBoardObject(browser.doc, id);
          return obj?.x === 512 && obj?.y === 384 && obj?.text === 'Updated live over WS';
        });

        // REST read must reflect the merged canonical CRDT state as well
        const listRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
          headers: { Authorization: `Bearer ${sess.owner_token}` },
        });
        const listBody = (await listRes.json()) as {
          objects: Array<{ id: string; x: number; y: number; text: string }>;
        };
        const merged = listBody.objects.find((o) => o.id === id);
        expect(merged?.x).toBe(512);
        expect(merged?.y).toBe(384);
        expect(merged?.text).toBe('Updated live over WS');
      } finally {
        browser.destroy();
      }
    } finally {
      await stack.close();
    }
  });
});
