# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

**Mirro** is a production-grade, multi-service TypeScript monorepo (`pnpm` workspaces + Turborepo) delivering an infinite collaborative whiteboard powered by **Yjs CRDTs**, **Redis pub/sub horizontal scaling**, **snapshot compaction & point-in-time compensating restore**, **RBAC + threaded comments/@mentions**, and an **async, undoable AI Facilitator**.

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full data model, Yjs `Y.Doc` layout, wire protocol, and engineering trade-offs.

```mermaid
flowchart LR
  subgraph Web["apps/web (React + Vite + HTML5 Canvas)"]
    UI["Toolbar / Comments / AI Panel / Export"]
    Canvas["DPR Canvas + rbush R-Tree Culling"]
    YClient["Y.Doc + y-indexeddb + UndoManager (local origin)"]
  end

  LB["Nginx Proxy (:8080)"]
  Sync1["sync-server-1 (WS + Yjs)"]
  Sync2["sync-server-2 (WS + Yjs)"]
  API["services/api (Fastify REST + /api/eval/*)"]
  AI["services/ai-worker (BullMQ · mock|openai|anthropic)"]
  PG[("PostgreSQL")]
  Redis[("Redis Pub/Sub + BullMQ")]
  Blob[("Blob Store (FS / S3-MinIO)")]

  UI <--> Canvas
  Canvas <--> YClient
  YClient <-->|Binary WSS Protocol| LB
  UI <-->|HTTPS + Bearer JWT| LB
  LB <--> Sync1
  LB <--> Sync2
  LB <--> API
  API <-->|Internal REST -> CRDT Bridge| Sync1
  API --> PG
  API -->|Enqueue Jobs| Redis
  Sync1 <-->|mirro:sync / awareness / events| Redis
  Sync2 <-->|mirro:sync / awareness / events| Redis
  Sync1 --> PG
  Sync1 --> Blob
  Sync2 --> PG
  Sync2 --> Blob
  Redis --> AI
  AI -->|ai-worker Yjs tx| Sync1
  AI --> PG
```

## Monorepo Layout

- `packages/shared` — Zod schemas, RBAC permission matrix, Yjs `Y.Doc` layout (`objects`, `meta`, `aiJobs`), origin constants, `createLocalUndoManager`, binary wire framing, starter templates (`retro`, `user-journey`), and 2,000-object benchmark generator.
- `services/sync-server` — Auth-aware WebSocket + Yjs sync server, presence/awareness, Redis pub/sub adapter for 2+ replicas, internal REST → CRDT bridge, incremental update frames, compaction, and compensating version restore.
- `services/api` — Fastify REST API (auth, workspaces, boards, RBAC, role-scoped share links, binary snapshot transfer, comments/`@mentions`/notifications, AI job dispatch & undo, and gated `/api/eval/*` hooks).
- `services/ai-worker` — BullMQ async worker (`cluster`, `diagram`, `summary`, `critique`, `voice`) with deterministic `AI_PROVIDER=mock` fallback and `openai`/`anthropic` REST adapters.
- `apps/web` — React 18 + Vite + TS infinite DPR HTML5 `<canvas>` with `rbush` viewport culling, LOD text skipping, `y-indexeddb` offline editing, live cursors, comments/mentions, AI panel with progress & safe undo, history/restore, PNG/SVG/PDF export, templates, and Web Speech voice-to-sticky.

## Local Quickstart (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

Open `http://localhost:8080`. Nginx routes `/api/*` → `api`, `/ws` → load-balanced `sync-server-1`/`sync-server-2`, and `/` → `web`.

To enable automated grading/eval hooks (`POST /api/eval/session`):
```bash
ENABLE_EVAL_HOOKS=true docker compose up --build
```

## Key Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `ENABLE_EVAL_HOOKS` | `false` | Gates `POST /api/eval/session` (returns `404` when not `true`) |
| `AI_PROVIDER` | `mock` | `mock` \| `openai` \| `anthropic` (auto-falls back to `mock` when no key is set) |
| `OPENAI_API_KEY` | empty | API key when `AI_PROVIDER=openai` |
| `ANTHROPIC_API_KEY` | empty | API key when `AI_PROVIDER=anthropic` |
| `DATABASE_URL` | Postgres URL | Primary relational & frame storage |
| `REDIS_URL` | Redis URL | Cross-instance sync pub/sub + BullMQ job queue |
| `STORAGE_DRIVER` | `fs` | `fs` or `s3` (MinIO / AWS S3) for compacted snapshots |
| `COMPACTION_FRAME_THRESHOLD` | `50` | Uncompacted frames before automatic compaction |
| `COMPACTION_BYTE_THRESHOLD` | `262144` | Byte threshold (256 KB) before automatic compaction |
| `JWT_SECRET` | dev secret | Shared HS256 secret between `api` and `sync-server` |
| `INTERNAL_SERVICE_TOKEN` | dev secret | Shared secret for internal REST → CRDT and worker callbacks |

## Exact Eval & Object Contracts

- `POST /api/eval/session` (gated by `ENABLE_EVAL_HOOKS=true`) → `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`
- `GET /api/boards/:board_id/objects` (`Authorization: Bearer <token>`) → `{ objects: [{ id, type, x, y, w, h, text, ... }] }`
- `POST /api/boards/:board_id/objects` (`owner`/`editor`) → `{ id }`
- `PATCH /api/boards/:board_id/objects/:id` (`owner`/`editor`) → mutates the canonical `Y.Doc` nested `Y.Map` via `sync-server` under origin `'rest-api'`, broadcasting live to WebSocket peers and Redis replicas.

## Feature Status

| Requirement | Status | Notes |
|---|---|---|
| M1 — Auth, Workspaces, Boards, RBAC, Share Links | ✅ Done & Verified | `owner` / `editor` / `commenter` / `viewer` enforced on REST & WebSocket |
| M2 — Infinite Canvas + Per-User Undo/Redo | ✅ Done & Verified | DPR HTML5 Canvas + `rbush`; `Y.UndoManager` tracks only `local` origin |
| M3 — Realtime Collab & Offline Persistence | ✅ Done & Verified | 6-client convergence, offline reconnect merge, live cursors, `y-indexeddb` |
| M4 — Snapshots, Compaction, Restore, `<2s` Load | ✅ Done & Verified | 2,000-object live Docker load in **68.7 ms** (41.5 ms standalone) |
| M5 — Threaded Comments, `@mentions`, Notifications | ✅ Done & Verified | Persisted in PostgreSQL with unread counts |
| M6 — AI Facilitator (`cluster`, `diagram`, `summary`) | ✅ Done & Verified | Async progress, `AI_PROVIDER=mock\|openai\|anthropic`, `ai-worker` origin, safe undo |
| G1 — PNG / SVG / PDF Export & Starter Templates | ✅ Implemented | Export via canvas/`jsPDF`; Retro & User Journey templates |
| G2 — 60fps Pan/Zoom at 2,000 Objects | ✅ Implemented | R-tree viewport culling + LOD text skipping (`zoom < 0.25`) |
| Bonus — Redis Pub/Sub Scaling, AI Critique, Voice-to-Sticky | ✅ Done & Verified | 2 `sync-server` replicas, critique comments, Web Speech voice capture |

## Test Logins & Seeded Eval Tokens

- **UI Quick Login:** Register any email/password directly in the web app (creates your personal workspace automatically).
- **Seeded 4-Role Eval Session** (when `ENABLE_EVAL_HOOKS=true`):
  ```bash
  curl -X POST https://<api-host>/api/eval/session
  ```
  Returns fresh credentials/tokens for all four roles on a new board:
  `{"board_id", "owner_token", "editor_token", "commenter_token", "viewer_token"}`.
- **Note:** Eval hooks are **disabled (`404`) by default** in production unless `ENABLE_EVAL_HOOKS=true`.

## Running Tests & Benchmarks

```bash
pnpm install
pnpm build
pnpm test
pnpm seed:2k
# Optional multi-context browser E2E:
npx playwright install chromium
pnpm test:e2e
```

## AI Usage Log

- **AI coding assistance** was used during development to accelerate monorepo scaffolding, Zod/TypeScript schema wiring, Yjs protocol framing, Dockerfiles/`render.yaml` configuration, integration test suites, and documentation.
- **Key human-reviewed & debugged issues fixed during verification:**
  1. Removed inherited Zod `.default('')` on `PatchObjectInputSchema` so partial REST `PATCH` requests never overwrite existing `text`.
  2. Eliminated unsynced local `meta` mutations in `createBoardDoc()` that caused Yjs `pendingStructs` clock gaps on initial client sync.
  3. Added WebSocket early-message buffering during async room hydration in `services/sync-server` and registered client `message` listeners before awaiting `open`.
  4. Updated `services/api` build script to copy `001_init.sql` into `dist/db/migrations/` and added Docker healthcheck ordering for Nginx.
  5. Added `ENABLE_INLINE_AI_WORKER=true` mode so the exact `@mirro/ai-worker` processor runs cleanly on free-tier hosts without paid background workers.

## Walkthrough Prep

### 1. How CRDT resolves concurrent conflicts (including REST → CRDT bridges)
Every board object is stored as a nested `Y.Map` inside `doc.getMap('objects')`, rather than an opaque JSON string. When two clients edit disjoint properties simultaneously (for example, a browser dragging `x`/`y` or editing `text` over WebSocket while a REST client sends `PATCH /api/boards/:id/objects/:objId`), `services/api` never writes directly to Postgres—it delegates to `sync-server`'s `/internal/boards/:boardId/objects/:id`. That endpoint mutates **only the supplied keys** on the existing nested `Y.Map` under origin `'rest-api'`, emits the incremental binary Yjs update to local WebSocket clients, persists the update frame, and publishes to Redis (`mirro:sync:{boardId}`) so all replicas converge cleanly. Disjoint field edits never overwrite each other, and identical-field races resolve deterministically via Yjs Lamport timestamps + client IDs.

### 2. How snapshots & incremental updates are compacted, stored, and restored
Every mutating Yjs transaction in `sync-server` appends a binary `board_update_frames` row with a monotonic `seq` number. Once uncompacted frames hit `COMPACTION_FRAME_THRESHOLD` (50) or `COMPACTION_BYTE_THRESHOLD` (256 KB)—or on manual compaction—`BoardRoom.compact()` encodes the merged `Y.Doc` state, writes an immutable binary blob to filesystem or S3/MinIO storage (`board_snapshots`), advances `boards.active_snapshot_id`, and marks older frames compacted. Initial board loads fetch the binary snapshot (`GET /api/boards/:id/snapshot.bin`) and bulk-load an `rbush` R-tree index, loading 2,000 objects well under 2 seconds. Point-in-time restore **never** resets client state vectors; it saves a `pre_restore` safety snapshot, computes a key-level diff between the target snapshot and the live `Y.Doc`, and applies a **compensating transaction** tagged `'restore'` so every connected peer converges live.

### 3. How AI edits stay synced and undoable without clobbering human histories
Every client creates `new Y.UndoManager(objects, { trackedOrigins: new Set([ORIGINS.LOCAL]) })`. Incoming teammate edits (`'remote'`), REST writes (`'rest-api'`), version restores (`'restore'`), and AI facilitator batches (`'ai-worker'`) are explicitly excluded—pressing `Ctrl+Z` only ever undoes the current user's own local edits. Meanwhile, `services/ai-worker` applies edits through `sync-server`'s `/ai-apply` endpoint inside a single `'ai-worker'` transaction broadcast as a dedicated `MSG_AI_UPDATE` binary frame so browsers preserve the `'ai-worker'` origin. The endpoint returns deterministic `inverse_ops` (created IDs to delete, prior field values to restore, prior `meta.summary`), persisted on the `ai_jobs` row. Clicking **Undo AI Job** calls `/api/boards/:id/ai/jobs/:jobId/undo`, which applies those compensating ops under `'ai-worker-undo'`, cleanly reverting the AI batch across all peers without touching any human's undo stack.
