# Phase 4 verification

> Historical verification record. The migration completed on 2026-11-27;
> production is live at `https://mygarments.yzlabs.dev` on `master`.

Staging: `https://plstaging.yzlabs.dev` (previously
`pocketledger-staging.adithyaselvam1102.workers.dev`)
Worker version at the Phase 4 test time: `7994b068-6c4d-4f41-94e1-4669cad1b851`

Production: `https://mygarments.yzlabs.dev`.

## Static assets (WP-4.1)

- `frontend` built with `VITE_PB_URL=/`.
- `GET /billing/` returned `200 text/html` with the SPA shell.
- `GET /api/does-not-exist` returned `404 application/json` from the Worker,
  not the SPA fallback.
- Wrangler config: `not_found_handling: "single-page-application"`,
  `run_worker_first: ["/api/*"]`.

## Barcode (WP-4.2)

- `GET /api/custom/barcode/{id}` on staging: `200 image/png`, 24,148 bytes.
- Decoded header: PNG signature plus `300 x 80`.
- No client-side fallback needed; server encoder is the production path.

## Cron and R2 export (WP-4.3)

- Bucket `pocketledger-backups` created and bound as `BACKUPS`.
- Cron `0 20 * * *` (20:00 UTC / 01:30 IST) deployed on staging.
- `POST /api/admin/maintenance` on staging:
  - pruned `109` logs older than 90 days
  - wrote `backups/staging/2026-11-22.ndjson`
  - first run: `2,019,412` bytes; after the staging contract run: `2,115,220` bytes
  - table counts: locations 2, users 5, categories 22, products 266, vendors 2,
    batches 2, movements 2379, stock 397, bills 874, bill items 1724,
    returns 51, return items 61, transfers 15, transfer items 134,
    system_logs 867, print_settings 1, files 0
- Object downloaded from remote R2 and checked: starts with
  `pocketledger-ndjson-v1`, ends with the `pocketledger-ndjson-end` footer.
- `/cdn-cgi/local/explorer/api/local/scheduled` invoked the scheduled handler
  locally: `outcome: ok`.
- Production and staging use separate keys (`backups/production/…` and
  `backups/staging/…`) so they cannot overwrite each other.
- `POST /api/admin/export` added for manual backups without pruning; verified
  `pruned_logs: 0`.
- Restore verified with `restore-export.mjs`: a 2,006,259-byte rehearsal export
  restored into a fresh local DO with `RESTORE PASS`, 4 users, 875 bills; login
  with a restored user succeeded and `created_by` expanded.
- Admin `/admin/backups` verified in the local browser: lists backups, creates
  a labeled manual backup, downloads it, and restores in place with typed
  `RESTORE`; the restore wrote a safety backup and returned the expected
  user/bill counts. During staging, custom writes returned `503` and reads
  stayed available; after abort, writes resumed.
- PITR remains the primary same-DO rollback path; NDJSON is the portable
  logical restore path.

## Secrets and observability (WP-4.4)

- Staging secrets: `IMPORT_TOKEN`, `JWT_SECRET` (`wrangler secret list`).
- `.dev.vars`, `temp/phase1/import-token` and `temp/phase1/jwt-secret` are
  git-ignored.
- `observability.enabled: true` in `wrangler.jsonc`.

## Deploy process (WP-4.5)

Owner decision: **no GitHub–Cloudflare integration**. The Worker is deployed
manually with a logged-in Wrangler after the frontend check/build
(`VITE_PB_URL=/`) and `npm run typecheck`.

- Staging: `plstaging.yzlabs.dev` → `npm run deploy:staging`
- Production: `mygarments.yzlabs.dev` → `npm run deploy`
- Both custom domains are declared in `worker/wrangler.jsonc`.
- Rehearsal: `pocketledger-rehearsal.adithyaselvam1102.workers.dev` — empty
  Worker/DO for the final snapshot, no custom domain and no cron.
- The earlier `deploy-worker.yml` workflow was removed.

## PWA and device test (WP-4.6)

- Staging served `/sw.js`; the browser reported an active service worker at
  scope `/`, `controller: true`, cache
  `workbox-precache-v2-https://pocketledger-staging…/`.
- Installed-PWA upgrade over a new deploy was not exercised in a real installed
  browser profile.
- Android and Windows companion-app device tests were **not run**: no device or
  companion runtime is attached to this environment. Receipt/label printing,
  camera barcode scan over HTTPS, the localhost companion HTTP path, QZ Tray
  WebSocket and the Flutter WebView path remain to be checked on hardware.

## Latency (WP-4.7)

Measured from the development workstation to staging (Singapore edge), not
from the outlet network. 20 logins, 30 product lists, 20 bill creates.

| operation | p50 | p95 | samples |
| --- | ---: | ---: | ---: |
| login | 109 ms | 127 ms | 20 |
| product list (25, active, name sort) | 99 ms | 179 ms | 30 |
| bill create (1 line) | 100 ms | 124 ms | 20 |

Head-of-line probe: a bill create issued while the 2 MB nightly export was
running took **787 ms** (export total 788 ms), versus a 124 ms bill-create p95.
The export blocks the single DO for roughly 0.65 s once per night at 01:30 IST.
Owner must decide whether that is acceptable or whether the export needs
chunking.

## Contract suite over the network

`PB_URL=https://pocketledger-staging… npm run test:contract`:

```
Test Files  11 passed (11)
Tests       117 passed (117)
Duration    73.39s
```

This run used the staging fixture and mutated it with the suite's temporary
records (the suite already cleans up most of them). It predates the
`plstaging.yzlabs.dev` custom domain.

## Read-only cutover smoke

`PB_URL=https://plstaging.yzlabs.dev npm run test:smoke`:

```
Test Files  1 passed (1)
Tests       6 passed (6)
Duration    21.22s
```

The suite performs no writes. It covers SPA fallback, JSON API 404, auth
rejection, role read access, lists/dashboard, records API, barcode PNG, and
the print logo.

## Gate 4 status

- Staging contract suite over the network: **pass (117/117)**.
- Device test: **blocked** on hardware (Android/Windows companion, printers).
- PWA installed-upgrade test: **not performed**; registration and active
  controller verified only.
- Latency: collected above; owner acceptance pending.

## Post-cutover (2026-11-27)

- Final snapshot imported into production: 909 bills, 1,795 bill items, 397
  stock rows, 2,450 movements, 4 users; reconciliation PASS.
- Production read-only smoke: 6/6.
- Users provisioned with preserved IDs and new passwords.
- Post-password-change production export created and restored into a scratch DO
  with `RESTORE PASS`.
- Final snapshot archived in `temp/snapshots/` and R2
  `snapshots/final-2026-11-27/`.
- Old VPS stopped; devices switched to the production domain.
