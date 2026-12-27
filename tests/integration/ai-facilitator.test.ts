import { describe, expect, it } from 'vitest';
import {
  addObjectToDoc,
  getBoardObject,
  listBoardObjects,
  ORIGINS,
  type AiJobRecord,
} from '../../packages/shared/src/index.js';
import { startTestStack, TestWsClient, waitFor } from './helpers.js';

describe('AI Facilitator (mock deterministic) & origin-isolated undo', () => {
  it('runs diagram, cluster, summary, critique, and voice jobs and preserves local undo isolation', async () => {
    const stack = await startTestStack({ enableEvalHooks: true, withAiWorker: true });
    try {
      const sessRes = await fetch(`${stack.api.url}/api/eval/session`, { method: 'POST' });
      const sess = (await sessRes.json()) as {
        board_id: string;
        owner_token: string;
        editor_token: string;
      };

      const client = new TestWsClient(stack.sync.wsUrl, sess.board_id, sess.owner_token);
      try {
        await client.connect();

        // Human adds local sticky notes
        addObjectToDoc(
          client.doc,
          { id: 's-perf', type: 'sticky', x: 80, y: 80, w: 180, h: 110, text: 'Reduce latency with Redis cache' },
          'owner',
          ORIGINS.LOCAL
        );
        addObjectToDoc(
          client.doc,
          { id: 's-auth', type: 'sticky', x: 290, y: 80, w: 180, h: 110, text: 'Enforce RBAC JWT permissions' },
          'owner',
          ORIGINS.LOCAL
        );
        client.undoManager.stopCapturing();
        addObjectToDoc(
          client.doc,
          { id: 's-human-latest', type: 'sticky', x: 500, y: 80, w: 180, h: 110, text: 'Human latest note' },
          'owner',
          ORIGINS.LOCAL
        );

        await waitFor(() => listBoardObjects(client.doc).length === 3);

        const waitJobDone = async (jobId: string): Promise<AiJobRecord> => {
          let latest!: AiJobRecord;
          await waitFor(async () => {
            const res = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/jobs`, {
              headers: { Authorization: `Bearer ${sess.owner_token}` },
            });
            const body = (await res.json()) as { jobs: AiJobRecord[] };
            const found = body.jobs.find((j) => j.id === jobId);
            if (!found) return false;
            latest = found;
            return found.status === 'completed' || found.status === 'failed';
          }, 5000);
          return latest;
        };

        // 1. Cluster stickies
        const clusterRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ type: 'cluster', selectedObjectIds: ['s-perf', 's-auth'] }),
        });
        expect(clusterRes.status).toBe(202);
        const { job: clusterJob } = (await clusterRes.json()) as { job: AiJobRecord };
        const clusterDone = await waitJobDone(clusterJob.id);
        expect(clusterDone.status).toBe('completed');
        await waitFor(() => listBoardObjects(client.doc).some((o) => o.type === 'frame'));

        // 2. Text-to-diagram (URL shortener)
        const diagRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ type: 'diagram', prompt: 'draw the architecture of a URL shortener' }),
        });
        const { job: diagJob } = (await diagRes.json()) as { job: AiJobRecord };
        const diagDone = await waitJobDone(diagJob.id);
        expect(diagDone.status).toBe('completed');
        await waitFor(() => listBoardObjects(client.doc).some((o) => o.text.includes('Key Gen Service')));

        // 3. Summary + action items
        const sumRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ type: 'summary' }),
        });
        const { job: sumJob } = (await sumRes.json()) as { job: AiJobRecord };
        const sumDone = await waitJobDone(sumJob.id);
        expect(sumDone.status).toBe('completed');

        // 4. Critique my design -> creates ai-critique comments + notifications
        const critRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ type: 'critique' }),
        });
        const { job: critJob } = (await critRes.json()) as { job: AiJobRecord };
        const critDone = await waitJobDone(critJob.id);
        expect(critDone.status).toBe('completed');
        const commentsRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/comments`, {
          headers: { Authorization: `Bearer ${sess.owner_token}` },
        });
        const commentsBody = (await commentsRes.json()) as { comments: Array<{ source: string }> };
        expect(commentsBody.comments.some((c) => c.source === 'ai-critique')).toBe(true);

        // 5. Voice-to-sticky
        const voiceRes = await fetch(`${stack.api.url}/api/boards/${sess.board_id}/ai/voice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sess.owner_token}` },
          body: JSON.stringify({ transcript: 'Add offline banner. Improve export speed. Ship Redis monitoring.' }),
        });
        const { job: voiceJob } = (await voiceRes.json()) as { job: AiJobRecord };
        const voiceDone = await waitJobDone(voiceJob.id);
        expect(voiceDone.status).toBe('completed');

        // Crucial check: human Ctrl+Z MUST undo 's-human-latest', NOT any AI batch!
        const countBeforeHumanUndo = listBoardObjects(client.doc).length;
        client.undoManager.undo();
        await waitFor(() => !getBoardObject(client.doc, 's-human-latest'));
        expect(listBoardObjects(client.doc).length).toBe(countBeforeHumanUndo - 1);
        expect(listBoardObjects(client.doc).some((o) => o.text.includes('Key Gen Service'))).toBe(true);

        // Crucial check: explicit AI job undo cleanly reverts ONLY that diagram batch
        const undoAiRes = await fetch(
          `${stack.api.url}/api/boards/${sess.board_id}/ai/jobs/${diagJob.id}/undo`,
          { method: 'POST', headers: { Authorization: `Bearer ${sess.owner_token}` } }
        );
        expect(undoAiRes.status).toBe(200);
        await waitFor(() => !listBoardObjects(client.doc).some((o) => o.text.includes('Key Gen Service')));
        // Earlier cluster frames stay intact
        expect(listBoardObjects(client.doc).some((o) => o.type === 'frame')).toBe(true);
      } finally {
        client.destroy();
      }
    } finally {
      await stack.close();
    }
  });
});
