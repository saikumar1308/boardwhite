import { describe, expect, it } from 'vitest';
import { addObjectToDoc, listBoardObjects, ORIGINS } from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('Eval session gating & RBAC enforcement', () => {
  it('returns 404 for POST /api/eval/session when ENABLE_EVAL_HOOKS is disabled', async () => {
    const stack = await startTestStack({ enableEvalHooks: false });
    try {
      const res = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      expect(res.status).toBe(404);
    } finally {
      await stack.close();
    }
  });

  it('enforces exact eval session contract and viewer/commenter write rejection on REST & WS', async () => {
    const stack = await startTestStack({ enableEvalHooks: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      expect(sessRes.status).toBe(201);
      const sess = (await sessRes.json()) as {
        board_id: string;
        owner_token: string;
        editor_token: string;
        commenter_token: string;
        viewer_token: string;
      };
      expect(sess.board_id).toBeTruthy();
      expect(sess.owner_token).toBeTruthy();
      expect(sess.editor_token).toBeTruthy();
      expect(sess.commenter_token).toBeTruthy();
      expect(sess.viewer_token).toBeTruthy();

      // Missing auth rejected
      const noAuth = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`);
      expect(noAuth.status).toBe(401);

      // Owner creates object -> returns { id }
      const createRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess.owner_token}`,
        },
        body: JSON.stringify({ type: 'sticky', x: 100, y: 120, w: 200, h: 120, text: 'Owner note' }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { id: string };
      expect(created.id).toBeTruthy();

      // Viewer & commenter can READ
      for (const token of [sess.viewer_token, sess.commenter_token]) {
        const readRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(readRes.status).toBe(200);
        const body = (await readRes.json()) as { objects: Array<{ id: string }> };
        expect(body.objects).toHaveLength(1);
      }

      // Viewer & commenter rejected on POST/PATCH/DELETE mutations
      for (const token of [sess.viewer_token, sess.commenter_token]) {
        const postRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ type: 'rect', x: 10, y: 10, w: 100, h: 60, text: 'Blocked' }),
        });
        expect(postRes.status).toBe(403);

        const patchRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects/${created.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ text: 'Hacked' }),
        });
        expect(patchRes.status).toBe(403);

        const delRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects/${created.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(delRes.status).toBe(403);
      }

      // Editor CAN mutate
      const editorPatch = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.editor_token}` },
        body: JSON.stringify({ text: 'Edited by editor' }),
      });
      expect(editorPatch.status).toBe(200);

      // Viewer attempting WS CRDT write receives AUTH_ERROR and server rejects mutation
      const viewerWs = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.viewer_token);
      try {
        await viewerWs.connect();
        addObjectToDoc(
          viewerWs.doc,
          { id: 'illegal-viewer-obj', type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'Should fail' },
          'viewer',
          ORIGINS.LOCAL
        );
        await waitFor(() => viewerWs.authErrors.length > 0);
        expect(viewerWs.authErrors[0].code).toBe('FORBIDDEN_WRITE');

        const verifyRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/objects`, {
          headers: { Authorization: `Bearer ${sess.owner_token}` },
        });
        const verifyBody = (await verifyRes.json()) as { objects: Array<{ id: string }> };
        expect(verifyBody.objects.some((o) => o.id === 'illegal-viewer-obj')).toBe(false);
        expect(listBoardObjects(viewerWs.doc).length).toBeGreaterThanOrEqual(1);
      } finally {
        viewerWs.destroy();
      }
    } finally {
      await stack.close();
    }
  });
});
