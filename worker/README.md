# Worker / contract suite

> **Status: migration complete.** Production is
> `https://mygarments.yzlabs.dev` on this Worker. `master` is the Worker
> codebase; the Go/PocketBase implementation is archived on `old-go-backend`.
> The Go-reference instructions below are historical golden validation, not the
> production path.

The Phase 0 suite drove the unmodified Go backend exactly as the frontend does:
the `pocketbase` JS SDK for collection calls and raw `fetch` with the raw token
for `/api/custom/*`. The same suite now runs against the local Worker.

## Historical: run against the Go reference

```bash
# one-time: build the Go binary and start a disposable copy of temp/testDB
worker/scripts/start-reference.sh --fresh

# in another terminal
cd worker
npm install
npm run test:contract
```

The reference server listens on `http://127.0.0.1:18090` and stores data in
`temp/phase0/pb_data` (git-ignored). `--fresh` re-copies the 2026-11-22 snapshot
and re-seeds the deterministic accounts from `shared/test-accounts.json`.

Override the target with `PB_URL=http://host:port npm run test:contract`.

## Golden results

Responses are normalised (ids, timestamps, JWTs, bill/transfer/batch numbers)
and compared with `test/contract/golden/`. Regenerate only when the Go
reference legitimately changes:

```bash
npm run test:contract:update
```

## Other scripts

- `npm run extract:usage` — regenerates `docs/pb-usage-inventory.md`, the
  shim's scope (WP-0.3).
- `npm run reference:start` — starts the seeded reference backend.

Gate 0: suite green against the Go backend on a fresh snapshot (117 tests,
11 files).

## Phase 1: Worker, schema, import

`src/index.ts` is a Hono Worker; `src/ledger-do.ts` is the single SQLite-backed
`LedgerDO` named `main`. The schema lives in numbered files under
`migrations/` and is applied on DO start under `blockConcurrencyWhile`,
recorded in `_migrations`.

**Schema changes:** add a new migration file (`0002_*.sql`), import it in
`src/ledger-do.ts`, and append it to `MIGRATIONS`. Never edit an already-applied
migration: `_migrations` will skip it. Update `src/pb-schema.ts` and
`PUBLIC_TABLES` when the change adds tables or fields exposed by the records
API/backup. The initial `0001_init.sql` is already applied everywhere.

```bash
# terminal 1: local Worker + Durable Object SQLite under temp/phase1/wrangler
cd worker && npm run dev

# terminal 2: import temp/testDB and print the reconciliation table
cd worker
npm run import:snapshot
npm run verify:schema
npm run reconcile
```

`import:snapshot` chunks rows over the admin routes and commits them in one
`transactionSync`; it refuses a non-empty DO. Re-running requires
`scripts/reset-local.sh` (then restart `npm run dev`). Users are deliberately
not imported — they are re-created with fresh password hashes (WP-3.7).
Staging uses the same flow with `WORKER_URL=https://… IMPORT_TOKEN=…` and a
secret set via `wrangler secret put IMPORT_TOKEN --env staging`.

Admin routes are protected by `IMPORT_TOKEN`; `.dev.vars` is git-ignored and
created from `.dev.vars.example` by `start-local.sh`.

## Phase 2: custom routes

All 30 `/api/custom/*` routes are ported into `src/domain/*` and dispatched
through `LedgerDO.custom()` inside `ctx.storage.transactionSync` for writes.
`src/index.ts` mirrors the Go route table and role sets (`requireAuth` +
`requireRole`); `Authorization` accepts the raw token the frontend sends and
`Bearer <token>`.

Minimal auth is already live so the gate can authenticate: PBKDF2-SHA256
100,000 iterations, 5-day HS256 JWT with the PocketBase payload shape.
`JWT_SECRET` must be set locally (`.dev.vars`) and as a Worker secret.

```bash
# local Worker must be running; database imported
WORKER_URL=http://127.0.0.1:8787 IMPORT_TOKEN=local-import-token \
  node scripts/seed-users.mjs
npm run test:phase2
```

`test:phase2` covers every custom route, role denials, billing/return/delete
rollbacks, transfers, stats net of refunds, barcode PNGs and the last-unit
concurrency case. Test-only admin fixtures (`/api/admin/products`, `/bills/:id`,
`/stock`, `/transfers/:id/items`) are protected by `IMPORT_TOKEN`.

## Phase 3: PocketBase-compatible records API

`src/records.ts` + `src/filter.ts` + `src/pb-schema.ts` implement the
collection surface the frontend uses:

- list/get/create/update/delete at `/api/collections/:collection/records`
- `page`, `perPage`, `filter`, `sort`, `fields`, `expand`
  (nested expands up to two levels; `skipTotal` is accepted and ignored)
- PocketBase metadata (`id`, `collectionId`, `collectionName`, physical
  `created`/`updated`), booleans as JSON booleans, JSON columns parsed
- per-collection rules from `collections/schema.go`, including POS bill scoping
  and the `stock` update restriction
- hooks: product `is_active` default/soft delete, location and vendor delete
  guards, user password hashing, `system_logs` metadata
- multipart `print_settings.logo`, public `GET /api/files/:collectionId/:recordId/:filename`

The table metadata lives in `src/pb-schema.ts`. Add fields there and in a
**new** numbered migration — not in the already-applied `0001_init.sql`.

```bash
# full Phase 0 contract suite against the local Worker (fixture DB + users seeded)
PB_URL=http://127.0.0.1:8787 npm run test:contract

# read-only cutover smoke (safe for staging; no creates/updates/deletes)
PB_URL=https://plstaging.yzlabs.dev npm run test:smoke
```

`scripts/seed-users.mjs` also creates the fixture's `Test Shop Two` and assigns
`pos2` to it, so the contract suite can run unchanged against the Worker.

## Phase 4: hosting, barcode, backups

- Static assets are served from `frontend/build` with SPA fallback
  (`not_found_handling: "single-page-application"`) and `/api/*` routed to the
  Worker first. Build with `VITE_PB_URL=/` for same-origin.
- Barcode output remains the server-side pure-TS Code128 PNG at
  `GET /api/custom/barcode/:id` (300×80, `image/png`); the client-side PNG
  fallback is not needed.
- A `scheduled()` handler runs daily at 20:00 UTC:
  - deletes `system_logs` older than 90 days
  - writes `backups/{production|staging}/YYYY-MM-DD.ndjson` to the `BACKUPS` R2 bucket
  - the export includes every table; file blobs are tagged as `$base64`
- `POST /api/admin/maintenance` (IMPORT_TOKEN) runs prune + export on demand.
- `POST /api/admin/export` (IMPORT_TOKEN) exports without pruning.
- Admin UI: `/admin/backups` lists R2 backups, creates a labeled manual backup,
  downloads one, and restores it in place. Restore requires typing `RESTORE`,
  creates a `pre-restore-*` safety backup first, and runs as one transaction.
- `JWT_SECRET` and `IMPORT_TOKEN` are Worker secrets; `observability.enabled`
  turns on Workers Logs.
- Custom domains are declared in `wrangler.jsonc`:
  staging `plstaging.yzlabs.dev`, production `mygarments.yzlabs.dev`.
  No GitHub–Cloudflare integration; deploy manually with a logged-in Wrangler.
- `rehearsal` is a separate empty Worker/DO for the final snapshot:
  `https://pocketledger-rehearsal.adithyaselvam1102.workers.dev`.
  It has no custom domain and no cron. Staging is already populated and the
  importer refuses a non-empty database, so use rehearsal for the final import.

```bash
# final snapshot: import into rehearsal, seed test users, then smoke it
node scripts/import-snapshot.mjs \
  --db /path/to/pb_data/data.db \
  --url https://pocketledger-rehearsal.adithyaselvam1102.workers.dev \
  --token "$IMPORT_TOKEN"
WORKER_URL=https://pocketledger-rehearsal.adithyaselvam1102.workers.dev \
  IMPORT_TOKEN="$IMPORT_TOKEN" node scripts/seed-users.mjs
PB_URL=https://pocketledger-rehearsal.adithyaselvam1102.workers.dev npm run test:smoke
```

`seed-users.mjs` creates test accounts only; production needs real staff
accounts created separately.

### Production users

The importer skips `users`, but imported rows keep the source `created_by`
values. Create production users with the **same ids** as the snapshot, or POS
historical bills become invisible (`billsOwn` filters on `created_by`) and
`expand=created_by` returns nothing.

```bash
# 1. Generate ids/emails/roles from the snapshot (passwords left blank)
node scripts/users-template.mjs \
  --db /path/to/pb_data/data.db \
  --out ../temp/production-users.json

# 2. Fill each password (new password; never reuse the PB hash), then create
WORKER_URL=https://mygarments.yzlabs.dev IMPORT_TOKEN="$IMPORT_TOKEN" \
  node scripts/provision-users.mjs --file ../temp/production-users.json
```

`provision-users.mjs` refuses missing IDs, invalid roles, and POS accounts
without `assigned_shop`. It does not create `Test Shop Two`.

The smoke suite defaults to the test accounts. For production, point it at a
local untracked file keyed by role:

```json
{
  "admin":  { "email": "...", "password": "..." },
  "manager":{ "email": "...", "password": "..." },
  "pos":    { "email": "...", "password": "..." },
  "stock":  { "email": "...", "password": "..." }
}
```

```bash
SMOKE_ACCOUNTS_FILE=../temp/production-smoke.json \
  PB_URL=https://mygarments.yzlabs.dev npm run test:smoke
```

```bash
# frontend must be built with VITE_PB_URL=/ first
cd ../frontend && npm run check && VITE_PB_URL=/ npm run build
cd ../worker && npm run typecheck

npm run deploy:staging
npm run deploy:rehearsal
# production after cutover
npm run deploy
```

### Deployments and Durable Object persistence

A normal `wrangler deploy` replaces Worker code/assets but **does not reset the
Durable Object**. The same Worker name, `LedgerDO` class, binding and
`DO_NAME = "main"` reuse the same SQLite storage.

- Frontend-only changes rebuild assets; the DO and its data are untouched.
- Backend changes are picked up when the DO restarts. With the default
  `deferred` strategy an active DO can keep old code for up to 5 minutes. For a
  migration during a maintenance window, deploy with
  `--durable-objects-code-update-mode immediate` to reset it right away.
- New migrations run in the constructor under `blockConcurrencyWhile`; check
  `/api/admin/health` → `migrations` after deploying.
- Renaming the Worker, the DO class, or `DO_NAME` creates a different storage
  identity. Do not do that without a data migration plan.
- Deleting the Worker/namespace is destructive; a normal deploy is not.

### Restoring a nightly export

NDJSON backups restore in two ways:

- **Admin UI** (`/admin/backups`) restores in place. It requires `RESTORE`,
  writes a `pre-restore-*` safety backup, blocks new writes during staging,
  then deletes and reinserts every table in one transaction. A failure rolls
  back; reads stay available.
- **`scripts/restore-export.mjs`** restores into a **fresh, empty** Worker/DO:

```bash
npx wrangler r2 object get \
  pocketledger-backups/backups/production/2026-11-27.ndjson \
  --remote --file /tmp/backup.ndjson

WORKER_URL=https://replacement-worker.example \
  IMPORT_TOKEN=... \
  node scripts/restore-export.mjs --file /tmp/backup.ndjson
```

Both include `users` and their PBKDF2 hashes, so logins survive. Manual/UI
backups are labeled (`manual-*`, `pre-restore-*`); the nightly one is dated.

PITR remains the primary same-DO time-travel path. Neither PITR nor an NDJSON
restore can recover writes made after the chosen backup.
