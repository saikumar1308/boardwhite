import { randomUUID } from 'node:crypto';
import type { AiInverseOp, AiJobStatus, AiJobType, AiMutationBatch, BoardObject } from '@mirro/shared';
import type { AiProvider } from './providers/types.js';

export interface AiJobPayload {
  jobId: string;
  boardId: string;
  type: AiJobType;
  requestedBy: string;
  input: {
    prompt?: string;
    selectedObjectIds?: string[];
    transcript?: string;
  };
}

export interface AiWorkerBridges {
  getBoardObjects(boardId: string): Promise<BoardObject[]>;
  applyBatch(boardId: string, batch: AiMutationBatch, actorId: string): Promise<AiInverseOp[]>;
  postCritiqueComment(boardId: string, objectId: string | null, body: string, notifyUserId?: string): Promise<void>;
  reportStatus(
    boardId: string,
    jobId: string,
    type: AiJobType,
    update: {
      status: AiJobStatus;
      progress: number;
      message: string;
      result?: Record<string, unknown> | null;
      inverseOps?: AiInverseOp[] | null;
      error?: string | null;
      createdObjectIds?: string[];
      parentFrameId?: string | null;
      summary?: unknown;
    }
  ): Promise<void>;
}

export function createHttpAiBridges(apiUrl: string, syncServerUrl: string, internalSecret: string): AiWorkerBridges {
  const apiBase = apiUrl.replace(/\/+$/, '');
  const syncBase = syncServerUrl.replace(/\/+$/, '');
  const headers = {
    'Content-Type': 'application/json',
    'x-internal-secret': internalSecret,
  };

  return {
    async getBoardObjects(boardId) {
      const res = await fetch(`${syncBase}/internal/boards/${encodeURIComponent(boardId)}/objects`, { headers });
      if (!res.ok) throw new Error(`Failed to fetch objects (${res.status})`);
      const data = (await res.json()) as { objects: BoardObject[] };
      return data.objects;
    },

    async applyBatch(boardId, batch, actorId) {
      const res = await fetch(`${syncBase}/internal/boards/${encodeURIComponent(boardId)}/ai-apply`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ batch, actorId }),
      });
      if (!res.ok) throw new Error(`Failed to apply AI batch (${res.status}): ${await res.text()}`);
      const data = (await res.json()) as { inverseOps: AiInverseOp[] };
      return data.inverseOps;
    },

    async postCritiqueComment(boardId, objectId, body, notifyUserId) {
      const res = await fetch(`${apiBase}/internal/ai/boards/${encodeURIComponent(boardId)}/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ objectId, body, notifyUserId }),
      });
      if (!res.ok) throw new Error(`Failed to post AI critique comment (${res.status})`);
    },

    async reportStatus(boardId, jobId, type, update) {
      await Promise.allSettled([
        fetch(`${apiBase}/internal/ai/jobs/${encodeURIComponent(jobId)}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            status: update.status,
            progress: update.progress,
            message: update.message,
            result: update.result,
            inverseOps: update.inverseOps,
            error: update.error,
          }),
        }),
        fetch(`${syncBase}/internal/boards/${encodeURIComponent(boardId)}/ai-job-status`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            id: jobId,
            type,
            status: update.status,
            progress: update.progress,
            message: update.message,
            createdObjectIds: update.createdObjectIds,
            parentFrameId: update.parentFrameId,
            summary: update.summary,
            error: update.error,
          }),
        }),
      ]);
    },
  };
}

function findNextOpenOrigin(objects: BoardObject[]): { x: number; y: number } {
  if (objects.length === 0) return { x: 100, y: 100 };
  let maxX = 0;
  let minY = Infinity;
  for (const o of objects) {
    maxX = Math.max(maxX, o.x + o.w);
    minY = Math.min(minY, o.y);
  }
  return {
    x: Math.min(Math.max(100, maxX + 120), 2400),
    y: Number.isFinite(minY) ? Math.max(60, minY) : 100,
  };
}

export async function processAiJob(
  payload: AiJobPayload,
  provider: AiProvider,
  bridges: AiWorkerBridges
): Promise<{ status: AiJobStatus; result: Record<string, unknown>; inverseOps: AiInverseOp[] }> {
  const { jobId, boardId, type, requestedBy, input } = payload;

  try {
    await bridges.reportStatus(boardId, jobId, type, {
      status: 'running',
      progress: 20,
      message: `Running ${type} analysis (${provider.name})...`,
    });

    const allObjects = await bridges.getBoardObjects(boardId);
    const openOrigin = findNextOpenOrigin(allObjects);

    if (type === 'cluster') {
      const selectedIds = new Set(input.selectedObjectIds ?? []);
      const stickies = allObjects.filter(
        (o) => o.type === 'sticky' && (selectedIds.size === 0 || selectedIds.has(o.id))
      );
      if (stickies.length === 0) {
        const result = { groups: [], message: 'No sticky notes found to cluster.' };
        await bridges.reportStatus(boardId, jobId, type, {
          status: 'completed',
          progress: 100,
          message: 'No sticky notes found to cluster',
          result,
          inverseOps: [],
        });
        return { status: 'completed', result, inverseOps: [] };
      }

      const plan = await provider.clusterStickies(stickies, input.prompt);

      await bridges.reportStatus(boardId, jobId, type, {
        status: 'applying',
        progress: 70,
        message: `Creating ${plan.groups.length} theme frames...`,
      });

      const creates: NonNullable<AiMutationBatch['creates']> = [];
      const patches: NonNullable<AiMutationBatch['patches']> = [];
      const baseX = Math.min(...stickies.map((s) => s.x));
      const baseY = Math.min(...stickies.map((s) => s.y));
      let cursorX = Math.max(60, baseX);

      for (const group of plan.groups) {
        const groupStickies = group.stickyIds
          .map((id) => stickies.find((s) => s.id === id))
          .filter((s): s is BoardObject => Boolean(s));
        if (groupStickies.length === 0) continue;

        const cols = Math.min(2, Math.max(1, groupStickies.length));
        const rows = Math.ceil(groupStickies.length / cols);
        const cardW = 190;
        const cardH = 120;
        const pad = 24;
        const headerH = 44;
        const frameW = cols * cardW + (cols + 1) * pad;
        const frameH = headerH + rows * cardH + (rows + 1) * pad;
        const frameId = `ai-frame-${randomUUID().slice(0, 8)}`;

        creates.push({
          id: frameId,
          type: 'frame',
          x: cursorX,
          y: Math.max(60, baseY - 20),
          w: frameW,
          h: frameH,
          text: group.theme,
          color: group.color,
          strokeColor: group.strokeColor,
          zIndex: -10,
        });

        groupStickies.forEach((s, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          patches.push({
            id: s.id,
            fields: {
              x: cursorX + pad + col * (cardW + pad),
              y: Math.max(60, baseY - 20) + headerH + pad + row * (cardH + pad),
              w: cardW,
              h: cardH,
              parentId: frameId,
            },
          });
        });

        cursorX += frameW + 48;
      }

      const inverseOps = await bridges.applyBatch(boardId, { creates, patches }, 'ai-worker');
      const result = {
        themeCount: creates.length,
        clusteredCount: patches.length,
        frameIds: creates.map((c) => c.id),
      };

      await bridges.reportStatus(boardId, jobId, type, {
        status: 'completed',
        progress: 100,
        message: `Clustered ${patches.length} stickies into ${creates.length} frames`,
        result,
        inverseOps,
        createdObjectIds: creates.map((c) => c.id),
        parentFrameId: creates[0]?.id ?? null,
      });

      return { status: 'completed', result, inverseOps };
    }

    if (type === 'diagram') {
      const prompt = input.prompt?.trim() || 'draw the architecture of a URL shortener';
      const plan = await provider.generateDiagram(prompt);

      await bridges.reportStatus(boardId, jobId, type, {
        status: 'applying',
        progress: 70,
        message: `Laying out "${plan.title}" (${plan.nodes.length} nodes)...`,
      });

      // Group nodes by layer
      const layers = new Map<number, typeof plan.nodes>();
      for (const n of plan.nodes) {
        if (!layers.has(n.layer)) layers.set(n.layer, []);
        layers.get(n.layer)!.push(n);
      }
      const sortedLayers = Array.from(layers.entries()).sort(([a], [b]) => a - b);

      const nodeW = 190;
      const nodeH = 74;
      const hGap = 44;
      const vGap = 76;
      const maxCols = Math.max(...sortedLayers.map(([, arr]) => arr.length), 1);
      const innerW = maxCols * nodeW + (maxCols - 1) * hGap;
      const innerH = sortedLayers.length * nodeH + (sortedLayers.length - 1) * vGap;
      const framePad = 48;
      const frameId = `ai-diag-${randomUUID().slice(0, 8)}`;
      const originX = openOrigin.x;
      const originY = openOrigin.y;

      const creates: NonNullable<AiMutationBatch['creates']> = [
        {
          id: frameId,
          type: 'frame',
          x: originX,
          y: originY,
          w: innerW + framePad * 2,
          h: innerH + framePad * 2 + 28,
          text: plan.title,
          color: 'rgba(248, 250, 252, 0.72)',
          strokeColor: '#334155',
          zIndex: -10,
        },
      ];

      const keyToId = new Map<string, string>();
      const nodeBounds = new Map<string, { x: number; y: number; w: number; h: number }>();

      sortedLayers.forEach(([, nodes], layerIdx) => {
        const rowW = nodes.length * nodeW + (nodes.length - 1) * hGap;
        const startX = originX + framePad + (innerW - rowW) / 2;
        const y = originY + framePad + 28 + layerIdx * (nodeH + vGap);
        nodes.forEach((n, idx) => {
          const id = `ai-node-${randomUUID().slice(0, 8)}`;
          const x = startX + idx * (nodeW + hGap);
          keyToId.set(n.key, id);
          nodeBounds.set(n.key, { x, y, w: nodeW, h: nodeH });
          creates.push({
            id,
            type: n.type,
            x,
            y,
            w: nodeW,
            h: nodeH,
            text: n.label,
            color: n.color,
            strokeColor: n.strokeColor,
            parentId: frameId,
            zIndex: layerIdx * 10 + idx,
          });
        });
      });

      for (const edge of plan.edges) {
        const fromId = keyToId.get(edge.from);
        const toId = keyToId.get(edge.to);
        const a = nodeBounds.get(edge.from);
        const b = nodeBounds.get(edge.to);
        if (!fromId || !toId || !a || !b) continue;
        creates.push({
          id: `ai-edge-${randomUUID().slice(0, 8)}`,
          type: 'connector',
          x: Math.min(a.x + a.w / 2, b.x + b.w / 2),
          y: Math.min(a.y + a.h / 2, b.y + b.h / 2),
          w: Math.max(10, Math.abs(b.x - a.x)),
          h: Math.max(10, Math.abs(b.y - a.y)),
          text: edge.label ?? '',
          fromId,
          toId,
          strokeColor: '#475569',
          strokeWidth: 2,
          parentId: frameId,
          zIndex: 5,
        });
      }

      const inverseOps = await bridges.applyBatch(boardId, { creates }, 'ai-worker');
      const result = {
        title: plan.title,
        frameId,
        nodeCount: plan.nodes.length,
        edgeCount: plan.edges.length,
        createdObjectIds: creates.map((c) => c.id),
      };

      await bridges.reportStatus(boardId, jobId, type, {
        status: 'completed',
        progress: 100,
        message: `Generated "${plan.title}" with ${plan.nodes.length} nodes & ${plan.edges.length} connectors`,
        result,
        inverseOps,
        createdObjectIds: creates.map((c) => c.id),
        parentFrameId: frameId,
      });

      return { status: 'completed', result, inverseOps };
    }

    if (type === 'summary') {
      const plan = await provider.summarizeBoard(allObjects, input.prompt);
      const summary = {
        text: plan.text,
        themes: plan.themes,
        actionItems: plan.actionItems,
        jobId,
        updatedAt: Date.now(),
      };

      await bridges.reportStatus(boardId, jobId, type, {
        status: 'applying',
        progress: 75,
        message: 'Publishing summary card & syncing board summary...',
      });

      const cardId = `ai-summary-${randomUUID().slice(0, 8)}`;
      const cardText = [
        'AI Board Summary',
        '',
        plan.text,
        '',
        'Action Items:',
        ...plan.actionItems.map((item, i) => `${i + 1}. [${(item.priority ?? 'medium').toUpperCase()}] ${item.text}`),
      ].join('\n');

      const inverseOps = await bridges.applyBatch(
        boardId,
        {
          creates: [
            {
              id: cardId,
              type: 'sticky',
              x: openOrigin.x,
              y: openOrigin.y,
              w: 360,
              h: Math.max(220, 150 + plan.actionItems.length * 36),
              text: cardText,
              color: '#EEF2FF',
              strokeColor: '#4F46E5',
              fontSize: 13,
              zIndex: allObjects.length + 5,
            },
          ],
          metaUpdates: { summary },
        },
        'ai-worker'
      );

      const result = { summary, cardId };
      await bridges.reportStatus(boardId, jobId, type, {
        status: 'completed',
        progress: 100,
        message: `Summary ready with ${plan.actionItems.length} action items`,
        result,
        inverseOps,
        createdObjectIds: [cardId],
        summary,
      });
      return { status: 'completed', result, inverseOps };
    }

    if (type === 'critique') {
      const plan = await provider.critiqueDesign(allObjects, input.prompt);
      await bridges.reportStatus(boardId, jobId, type, {
        status: 'applying',
        progress: 70,
        message: `Posting ${plan.comments.length} design critique comments...`,
      });

      for (const c of plan.comments) {
        await bridges.postCritiqueComment(boardId, c.objectId, c.body, requestedBy);
      }

      const result = { commentCount: plan.comments.length, comments: plan.comments };
      await bridges.reportStatus(boardId, jobId, type, {
        status: 'completed',
        progress: 100,
        message: `Posted ${plan.comments.length} structured critique comments`,
        result,
        inverseOps: [],
      });
      return { status: 'completed', result, inverseOps: [] };
    }

    // voice-to-sticky-notes
    const transcript = (input.transcript ?? input.prompt ?? '').trim();
    const plan = await provider.voiceToStickies(transcript);
    await bridges.reportStatus(boardId, jobId, type, {
      status: 'applying',
      progress: 75,
      message: `Creating ${plan.stickies.length} sticky notes from voice transcript...`,
    });

    const frameId = `ai-voice-${randomUUID().slice(0, 8)}`;
    const cols = Math.min(3, Math.max(1, plan.stickies.length));
    const rows = Math.ceil(plan.stickies.length / cols);
    const cardW = 190;
    const cardH = 120;
    const pad = 20;

    const creates: NonNullable<AiMutationBatch['creates']> = [
      {
        id: frameId,
        type: 'frame',
        x: openOrigin.x,
        y: openOrigin.y,
        w: cols * cardW + (cols + 1) * pad,
        h: 44 + rows * cardH + (rows + 1) * pad,
        text: 'Voice Capture Notes',
        color: 'rgba(255, 247, 237, 0.72)',
        strokeColor: '#EA580C',
        zIndex: -10,
      },
    ];

    plan.stickies.forEach((s, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      creates.push({
        id: `ai-vsticky-${randomUUID().slice(0, 8)}`,
        type: 'sticky',
        x: openOrigin.x + pad + col * (cardW + pad),
        y: openOrigin.y + 44 + pad + row * (cardH + pad),
        w: cardW,
        h: cardH,
        text: s.text,
        color: s.color,
        strokeColor: '#CA8A04',
        parentId: frameId,
        zIndex: allObjects.length + idx,
      });
    });

    const inverseOps = await bridges.applyBatch(boardId, { creates }, 'ai-worker');
    const result = { stickyCount: plan.stickies.length, frameId };
    await bridges.reportStatus(boardId, jobId, type, {
      status: 'completed',
      progress: 100,
      message: `Created ${plan.stickies.length} sticky notes from transcript`,
      result,
      inverseOps,
      createdObjectIds: creates.map((c) => c.id),
      parentFrameId: frameId,
    });
    return { status: 'completed', result, inverseOps };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown AI worker error';
    await bridges.reportStatus(boardId, jobId, type, {
      status: 'failed',
      progress: 100,
      message,
      error: message,
    });
    throw err;
  }
}
