# Mirro — Architecture

## System Overview

```mermaid
flowchart LR
  subgraph Client["apps/web (React + Vite + HTML5 Canvas)"]
    UI["Toolbar / Comments / AI Panel / Export"]
    Canvas["DPR Canvas + rbush R-Tree Culling"]
    YClient["Y.Doc + y-indexeddb + Y.UndoManager (local origin)"]
  end

  LB["Nginx Reverse Proxy / Cloud HTTPS Edge"]

  subgraph Sync["Realtime Sync Layer (Horizontally Scalable)"]
    Sync1["sync-server-1 (WS + Yjs)"]
    Sync2["sync-server-2 (WS + Yjs)"]
  end

  API["services/api (Fastify REST + /api/eval/*)"]
  AI["services/ai-worker (BullMQ / Inline Free-Tier Mode)"]

  subgraph Infra["Persistence & Messaging"]
    PG[("PostgreSQL 16")]
    Redis[("Redis 7 (Pub/Sub + BullMQ)")]
    Blob[("Blob Store (FS / S3-R2-MinIO)")]
  end

  UI <--> Canvas
  Canvas <--> YClient
  YClient <-->|"Binary WSS Protocol"| LB
  UI <-->|"HTTPS + Bearer JWT"| LB

  LB <--> Sync1
  LB <--> Sync2
  LB <--> API

  API <-->|"Internal Secret Bridge (REST -> CRDT)"| Sync1
  API --> PG
  API -->|"BullMQ enqueue (or inline free tier)"| Redis

  Sync1 <-->|"mirro:sync / awareness / events"| Redis
  Sync2 <-->|"mirro:sync / awareness / events"| Redis
  Sync1 --> PG
  Sync1 --> Blob
  Sync2 --> PG
  Sync2 --> Blob

  Redis --> AI
  AI -->|"ai-worker Yjs tx + inverse_ops"| Sync1
  AI --> PG
```

## Service Boundaries

- **`apps/web`** — React 18 + Vite + TypeScript client rendering all board objects directly onto a DPR-scaled HTML5 `<canvas>` with an `rbush` R-tree spatial index (no per-object React re-renders during pan/zoom). Hydrates offline edits from `y-indexeddb`, downloads binary snapshots for sub-2s boot, and isolates `Y.UndoManager` to `ORIGINS.LOCAL`.
- **`services/sync-server`** — Auth-aware WebSocket server (`ws` + `y-protocols`) owning the canonical in-memory `Y.Doc` per active board room. Enforces RBAC on write frames (`viewer`/`commenter` receive `FORBIDDEN_WRITE`), replicates updates and awareness across replicas via Redis pub/sub, writes incremental binary update frames, performs compaction, and serves internal `/internal/boards/:boardId/*` endpoints.
- **`services/api`** — Fastify REST API handling auth (`crypto.scrypt` + HS256 JWT), workspaces, boards, role-scoped share links, binary snapshot downloads, threaded comments/`@mentions`/notifications, AI job dispatch/undo, and `ENABLE_EVAL_HOOKS`-gated `/api/eval/session`. Supports `ENABLE_INLINE_AI_WORKER=true` for zero-cost deployments without a separate background worker.
- **`services/ai-worker`** — Async BullMQ worker executing `cluster`, `diagram`, `summary`, `critique`, and `voice` facilitator jobs with deterministic `AI_PROVIDER=mock` fallback and optional `openai` / `anthropic` adapters.
- **`packages/shared`** — Single source of truth for Zod schemas, RBAC permission matrix, origin constants, Yjs helpers, binary wire protocol, starter templates, and the 2,000-object benchmark generator.

## Data Model

### 1. Relational Schema (PostgreSQL — `services/api/src/db/migrations/001_init.sql`)

| Table | Purpose & Key Columns |
|---|---|
| `users` | `id`, `email UNIQUE`, `password_hash`, `display_name`, `avatar_color` |
| `workspaces` / `workspace_members` | Multi-tenant workspace grouping & member roles |
| `boards` | `id`, `workspace_id`, `title`, `created_by`, `is_eval`, `template_key`, `active_snapshot_id`, `current_seq`, `object_count`, `deleted_at` |
| `board_members` | Per-board RBAC (`owner`, `editor`, `commenter`, `viewer`), `UNIQUE(board_id, user_id)` |
| `share_links` | SHA-256 `token_hash`, scoped `role` (`editor`/`commenter`/`viewer`), `expires_at`, `revoked_at` |
| `board_snapshots` | Compacted/manual/pre-restore/restore snapshot metadata (`seq`, `kind`, `storage_key`, `byte_size`, `object_count`, `state_vector`) |
| `board_update_frames` | Incremental binary Yjs updates (`board_id`, `seq`, `origin`, `actor_id`, `update_blob`, `compacted_into_snapshot_id`) |
| `comments` | Threaded comments (`object_id`, `parent_id`, `author_name`, `body`, `mentions JSONB`, `source: user \| ai-critique`, `resolved`) |
| `notifications` | Persisted `@mention` & AI critique alerts with `read_at` |
| `ai_jobs` | Async job lifecycle (`type`, `status`, `progress`, `message`, `input`, `result`, `inverse_ops JSONB`, `undone_at`) |
| `audit_logs` | Board/workspace mutation trail (`actor_id`, `action`, `resource_type`, `metadata`) |

### 2. Yjs `Y.Doc` Structure

- **`objects` (`Y.Map<Y.Map<unknown>>`)** — Keyed by `objectId`. Nested `Y.Map` per object (`id`, `type`, `x`, `y`, `w`, `h`, `text`, `color`, `strokeColor`, `strokeWidth`, `fontSize`, `zIndex`, `rotation`, `locked`, `parentId`, `fromId`, `toId`, `fromPoint`, `toPoint`, timestamps/actors). Property-level storage ensures concurrent edits to disjoint fields merge without lost updates.
- **`meta` (`Y.Map<unknown>`)** — Board `title`, `schemaVersion`, synced `summary` (`{ text, themes, actionItems, jobId, updatedAt }`), and `lastRestore`.
- **`aiJobs` (`Y.Map<Y.Map<unknown>>`)** — Live progress entries (`queued` → `running` → `applying` → `completed` / `failed`) streamed to all connected peers.

### 3. Origin Tagging & Binary Wire Protocol

Transactions are tagged with explicit origins (`local`, `remote`, `rest-api`, `ai-worker`, `ai-worker-undo`, `restore`, `indexeddb`, `hydrate`). Wire frames:
- `0` (`MSG_SYNC`): standard `y-protocols/sync`
- `1` (`MSG_AWARENESS`): live cursors, names, selection state
- `2` (`MSG_AI_UPDATE`): preserves `ai-worker` / `ai-worker-undo` origin so client `Y.UndoManager` never tracks AI batches
- `3` (`MSG_AUTH_ERROR`): RBAC write rejections
- `4` (`MSG_SERVER_EVENT`): JSON events (`snapshot_restored`, `compacted`, `comment_created`, `ai_job_updated`)

## Key Trade-Offs

1. **REST → CRDT bridge instead of dual-writing Postgres:** Routing `POST`/`PATCH`/`DELETE /api/boards/:id/objects` through `sync-server`'s internal HTTP endpoint adds one internal network hop (~2–5 ms) compared to direct SQL updates, but guarantees a **single source of truth** so REST writes and WebSocket CRDT edits always converge cleanly and broadcast live.
2. **Nested `Y.Map` per object vs. serialized JSON blobs:** Slightly higher memory/snapshot overhead (~615 KB for 2,000 objects), but enables true field-level conflict-free merging (e.g., REST updating `x,y` while a user edits `text`).
3. **Compensating restores & AI `inverse_ops` vs. resetting Yjs documents:** Restoring a version or undoing an AI batch computes a compensating transaction tagged `'restore'` or `'ai-worker-undo'` instead of replacing the `Y.Doc`. This avoids disconnecting clients or corrupting vector clocks, and keeps every human user's `Y.UndoManager` strictly scoped to their own local edits.
4. **HTML5 2D Canvas + `rbush` vs. DOM/SVG nodes:** Harder to style than React DOM elements and requires custom hit-testing/text wrapping, but eliminates per-object React re-renders and delivers smooth panning/zooming with **`68.7 ms` live load** on 2,000 objects.
5. **Inline AI worker mode (`ENABLE_INLINE_AI_WORKER=true`) for free-tier hosting:** Production/Compose uses a dedicated BullMQ `ai-worker` container for fault isolation and independent scaling. Free-tier Render has no free Background Workers, so enabling inline mode executes the exact same `@mirro/ai-worker` processor inside `api` with zero extra sleeping services.
6. **Filesystem blob store default vs. S3/R2:** Docker Compose and local dev default to `STORAGE_DRIVER=fs` (zero extra credentials required), while production supports `STORAGE_DRIVER=s3` (Cloudflare R2, MinIO, AWS S3) for durable snapshots across ephemeral container restarts.
