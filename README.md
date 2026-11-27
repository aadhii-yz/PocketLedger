# PocketLedger

A minimal yet powerful web-based **Inventory** and **Billing** system for small businesses, with silent thermal and label printing support.

> [!IMPORTANT]
> PocketLedger is live on Cloudflare. The Go/PocketBase backend is archived on the
> `old-go-backend` branch; `master` is the Worker rewrite.

---

## Table of Contents

- [Status](#status)
- [Stack](#stack)
- [Production URLs](#production-urls)
- [Project Structure](#project-structure)
- [Local Development](#local-development)
- [Testing](#testing)
- [Deployment](#deployment)
- [User Roles](#user-roles)
- [Data Model](#data-model)
- [API Surface](#api-surface)
- [Backups](#backups)
- [Companion App](#companion-app)
- [Documentation](#documentation)
- [License](#license)

---

## Status

- Migration to Cloudflare Workers completed **2026-11-27**.
- Production runs the Worker/Durable Object backend.
- The old VPS/PocketBase system is stopped.
- `master` contains the current Worker codebase.
- `old-go-backend` preserves the last Go/PocketBase implementation.

## Stack

| Layer | Technology |
|---|---|
| Backend | [Cloudflare Workers](https://workers.cloudflare.com/) + [Hono](https://hono.dev/) |
| Database | One SQLite-backed Durable Object (`LedgerDO`, instance `main`) |
| Frontend | [SvelteKit](https://svelte.dev/) — static SPA, Svelte 5 runes, PWA |
| Companion App | Flutter — silent printing + embedded WebView |
| Docs Site | [Starlight](https://starlight.astro.build/) (Astro) |

There is no VPS, Go binary, external SQL database, or PocketBase process in
production.

## Production URLs

| Environment | URL |
|---|---|
| Production | `https://mygarments.yzlabs.dev` |
| Staging | `https://plstaging.yzlabs.dev` |
| Rehearsal | `https://pocketledger-rehearsal.adithyaselvam1102.workers.dev` |

The Worker serves both the SPA and `/api/*`; `mygarments.yzlabs.dev` and
`plstaging.yzlabs.dev` are Cloudflare Custom Domains.

## Project Structure

```
PocketLedger/
├── worker/           # Cloudflare Worker, Durable Object, migrations, tests
├── frontend/         # SvelteKit PWA (built into frontend/build)
├── companion_app/    # Flutter companion app (silent printing)
├── docs-site/        # Starlight documentation site
├── docs/             # Migration records, setup notes, follow-ups
├── backend/          # Archived Go/PocketBase implementation
└── temp/             # Ignored scratch, snapshots, local fixtures
```

The Go backend remains on disk for reference and on `old-go-backend`; it is not
deployed.

## Local Development

### Prerequisites

- Node.js 22+
- npm
- Flutter SDK 3.x _(companion app only)_
- A Cloudflare login for deployment only

### Frontend

```bash
cd frontend
npm ci
npm run check
VITE_PB_URL=/ npm run build
```

### Worker

The Worker uses `workerd` and a local SQLite-backed Durable Object. A fresh
local fixture needs the snapshot in `temp/testDB/` and the seed accounts:

```bash
cd worker
bash scripts/reset-local.sh

# terminal 1
npm run dev

# terminal 2
node scripts/import-snapshot.mjs --url http://127.0.0.1:8787 --token local-import-token
WORKER_URL=http://127.0.0.1:8787 IMPORT_TOKEN=local-import-token node scripts/seed-users.mjs
PB_URL=http://127.0.0.1:8787 npm run test:smoke
```

For full-stack frontend development, run `npm run dev` in `worker/` and
`npm run dev` in `frontend/` with `VITE_PB_URL=http://localhost:8787`.

The old root `Makefile` still contains Go/PocketBase targets; use the Worker and
frontend commands above for current development.

## Testing

| Test | Where |
|---|---|
| Contract suite (117) | Local Worker, disposable fixture |
| Phase 2 suite (21) | Local Worker, same fixture |
| Read-only smoke (6) | Staging or production |
| Full contract suite | Never production |

```bash
cd worker
PB_URL=http://127.0.0.1:8787 npm run test:contract
PHASE2_URL=http://127.0.0.1:8787 npm run test:phase2
PB_URL=https://plstaging.yzlabs.dev npm run test:smoke
```

The full contract suite mutates data and must not run against production. See
[`AGENTS.md`](AGENTS.md) and [`worker/README.md`](worker/README.md) for the full
fixture and test procedures.

## Deployment

Worker deploys are manual; there is no GitHub–Cloudflare integration.

```bash
cd frontend
npm run check
VITE_PB_URL=/ npm run build

cd ../worker
npm run typecheck

npm run deploy:staging   # plstaging.yzlabs.dev
npm run deploy           # mygarments.yzlabs.dev
```

Production secrets are `JWT_SECRET` and `IMPORT_TOKEN`. Schema changes use
numbered SQL migrations in `worker/migrations/`; do not edit an applied
migration. See [`worker/README.md`](worker/README.md).

## User Roles

| Role | Dashboard | Access |
|---|---|---|
| `admin` | `/admin` | Users, system logs, backups, full access |
| `manager` | `/manager` | Reports, sales, stock overview, transfers, stats, print settings |
| `pos` | `/billing` | Create bills for their assigned shop only |
| `stock_entry` | `/stock` | Inventory, products, stock movements, transfers, stats |

`pos` users are restricted to their `assigned_shop`. Managers and stock-entry
users can operate across locations.

## Data Model

The Durable Object stores 16 PocketBase-compatible tables in one SQLite
database. IDs are 15-character strings; relations are text IDs. There are no
SQL foreign-key constraints; imports, handlers, and guards maintain referential
integrity.

Primary tables: `locations`, `users`, `categories`, `products`, `stock`,
`vendors`, `stock_batches`, `stock_movements`, `stock_transfers`,
`stock_transfer_items`, `bills`, `bill_items`, `bill_returns`,
`bill_return_items`, `print_settings`, and `system_logs`.

Schema source: `worker/migrations/0001_init.sql`, `worker/src/pb-schema.ts`, and
the serialized reference `backend/pb_schema.json`.

## API Surface

- PocketBase-compatible records API: `/api/collections/:collection/records`
- Custom business routes: `/api/custom/*`
- Public logo files: `/api/files/:collectionId/:recordId/:filename`
- Health: `/api/health`

The exact frontend↔backend contract is in
[`FRONTEND_BACKEND_API_CONTRACT.md`](FRONTEND_BACKEND_API_CONTRACT.md).

## Backups

- Nightly NDJSON export to R2 at 20:00 UTC / 01:30 IST.
- Manual backup and in-place restore in **Admin → Backups**.
- Restores include users, password hashes, IDs, and file blobs.
- Cloudflare Durable Object SQLite PITR covers 30 days.
- The final PocketBase snapshot is preserved under `temp/snapshots/` and in R2
  under `snapshots/final-2026-11-27/`.

## Companion App

The Flutter companion app (`companion_app/`) bridges the browser PWA to local
USB/TCP printers:

- embedded WebView with the `FlutterPrint` JS channel;
- local HTTP server on `localhost:8765` for browser printing;
- TSPL label printing (TVS LP 46 dlite) and ESC/POS receipts (TVS RP 3230);
- WiFi setup wizard for the label printer.

Companion builds remain manual through
`.github/workflows/build-companion.yml`.

## Documentation

Full user documentation: **[https://aadhii-yz.github.io/PocketLedger/](https://aadhii-yz.github.io/PocketLedger/)**

Migration records and follow-ups live in [`docs/`](docs/), including
[`MIGRATION_PLAN.md`](MIGRATION_PLAN.md) and
[`docs/migration-followups.md`](docs/migration-followups.md).

```bash
cd docs-site
npm run dev     # localhost:4321/PocketLedger
npm run build   # output to docs-site/dist/
```

## License

[MIT](LICENSE) © Adithya and Nitheshkumar
