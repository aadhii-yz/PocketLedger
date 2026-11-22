# Worker / contract suite

Phase 0 safety net for the PocketBase → Hono/Cloudflare migration. The suite
drives the **unmodified Go backend** exactly as the frontend does: the
`pocketbase` JS SDK for collection calls and raw `fetch` with the raw token for
`/api/custom/*`.

## Run against the Go reference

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
`LedgerDO` named `main`. The schema lives in `migrations/0001_init.sql` and is
applied on DO start under `blockConcurrencyWhile`, recorded in `_migrations`.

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
