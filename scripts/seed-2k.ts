import * as Y from 'yjs';
import {
  ORIGINS,
  createBoardDoc,
  generateBenchmarkObjects,
  getObjectsMap,
  listBoardObjects,
} from '../packages/shared/src/index.js';

/**
 * Standalone 2,000-object benchmark script.
 * Can optionally seed a live API server when MIRRO_API_URL & ENABLE_EVAL_HOOKS=true are set.
 */
async function main() {
  const count = Number(process.env.SEED_COUNT ?? 2000);
  const objects = generateBenchmarkObjects(count);

  const tBuildStart = performance.now();
  const doc = createBoardDoc(`Benchmark ${count} Objects`);
  doc.transact(() => {
    const map = getObjectsMap(doc);
    const now = Date.now();
    for (const item of objects) {
      const m = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(item)) {
        if (v !== undefined) m.set(k, v);
      }
      m.set('createdAt', now);
      m.set('updatedAt', now);
      map.set(item.id, m);
    }
  }, ORIGINS.REST_API);
  const tBuildMs = performance.now() - tBuildStart;

  const snapshot = Y.encodeStateAsUpdate(doc);
  const tLoadStart = performance.now();
  const clientDoc = createBoardDoc();
  Y.applyUpdate(clientDoc, snapshot, ORIGINS.HYDRATE);
  const loaded = listBoardObjects(clientDoc);
  const tLoadMs = performance.now() - tLoadStart;

  console.log(
    JSON.stringify(
      {
        seededObjects: loaded.length,
        snapshotBytes: snapshot.byteLength,
        snapshotKB: Number((snapshot.byteLength / 1024).toFixed(1)),
        buildTimeMs: Number(tBuildMs.toFixed(1)),
        binaryApplyAndListMs: Number(tLoadMs.toFixed(1)),
        under2sTarget: tLoadMs < 2000,
      },
      null,
      2
    )
  );

  // If live API URL is provided, seed via eval session + REST endpoint
  const apiUrl = process.env.MIRRO_API_URL;
  if (apiUrl) {
    const sessRes = await fetch(`${apiUrl.replace(/\/+$/, '')}/api/eval/session`, { method: 'POST' });
    if (!sessRes.ok) {
      throw new Error(`Eval session failed (${sessRes.status}). Ensure ENABLE_EVAL_HOOKS=true.`);
    }
    const sess = (await sessRes.json()) as { board_id: string; owner_token: string };
    const seedRes = await fetch(`${apiUrl.replace(/\/+$/, '')}/api/boards/${sess.board_id}/seed-benchmark`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sess.owner_token}`,
      },
      body: JSON.stringify({ count }),
    });
    if (!seedRes.ok) throw new Error(`Seed failed (${seedRes.status}): ${await seedRes.text()}`);
    const snapStart = performance.now();
    const binRes = await fetch(`${apiUrl.replace(/\/+$/, '')}/api/boards/${sess.board_id}/snapshot.bin`, {
      headers: { Authorization: `Bearer ${sess.owner_token}` },
    });
    const binBytes = new Uint8Array(await binRes.arrayBuffer());
    const remoteDoc = createBoardDoc();
    Y.applyUpdate(remoteDoc, binBytes, ORIGINS.HYDRATE);
    const totalMs = performance.now() - snapStart;
    console.log(
      JSON.stringify({
        liveBoardId: sess.board_id,
        liveObjectCount: listBoardObjects(remoteDoc).length,
        liveTransferAndApplyMs: Number(totalMs.toFixed(1)),
      })
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
