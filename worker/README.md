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
