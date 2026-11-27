# Repository Guidelines

Guide for AI assistants working in the PocketLedger monorepo: a single-store point-of-sale + inventory system. A Cloudflare Worker (Hono + one SQLite-backed Durable Object) serves a SvelteKit PWA; a Flutter companion app bridges browsers to USB/TCP thermal printers; a Starlight docs site documents the product.

## Migration status

- **Complete.** Production cut over to `https://mygarments.yzlabs.dev` on 2026-11-27.
- `master` is the Worker rewrite. The old Go/PocketBase backend is archived on `old-go-backend` and still present in `backend/` for reference.
- Staging: `https://plstaging.yzlabs.dev`. Rehearsal: `https://pocketledger-rehearsal.adithyaselvam1102.workers.dev`.
- There is no VPS, Go binary, PocketBase process, or external SQL database in production.

## Project Overview

Current production components:

1. **`worker/`** — Hono Worker + `LedgerDO`, the SQLite-backed Durable Object named `main`. Serves `/api/*` and the built SPA through Workers Assets. Schema migrations live in `worker/migrations/`. Deploys are manual.
2. **`frontend/`** — SvelteKit 3 / Svelte 5 (runes mode) static-adapter PWA, Tailwind CSS v4. Built to `frontend/build/` and served by the Worker.
3. **`companion_app/`** — Flutter app (`pocketledger_print`, v1.2.1) that prints to LAN/USB thermal printers (TSPL label + ESC/POS receipt). Dual mode: embedded WebView (JS channel) or local HTTP server on `localhost:8765` for browser users.
4. **`docs-site/`** — Starlight (Astro) docs deployed to GitHub Pages at `https://aadhii-yz.github.io/PocketLedger/`.
5. **`backend/`** — archived Go + PocketBase v0.39.9 implementation. Do not deploy it; preserved on `old-go-backend`.

Roles (backend → frontend): `admin`, `manager`, `pos` → `billing`, `stock_entry` → `stock`.

## Architecture & Data Flow

### Archived Go backend (`backend/`, branch `old-go-backend`)

> This section documents the retired implementation. Do not deploy or extend it
> for production; use `worker/` and the Worker conventions below.

- **Schema is self-healing, not migrated.** `collections.CreateCollections` runs at every startup; each `ensure*` function uses a two-branch pattern: if the collection exists, add missing fields/indexes and tighten rules; if not, create fresh. `EnsureDefaultLocations` runs after to back-fill rows (created timestamps, location defaults). Adding a field or index means editing **both** branches.
- **`created` timestamps are not automatic.** PocketBase v0.39.x only creates a physical `created` column when a collection has an explicit `&core.AutodateField{Name: "created", OnCreate: true}`. Without it, any filter/sort on `created` fails with "unknown field". Always add it in both branches when a collection needs chronological queries, and back-fill existing rows.
- **All custom routes** are registered in `main.go` under `/api/custom`, group-bound to `apis.RequireAuth()`, with per-route `middleware.RequireRole(...)` (chain after `RequireAuth`). Full route table (30 routes):

| Method | Path | Roles |
|---|---|---|
| GET | `/barcode/{productId}` | all (auth) |
| POST | `/barcode/generate` | admin, manager, stock_entry |
| POST | `/bills/create` | admin, manager, pos |
| POST | `/bills/delete/{id}` | admin, manager |
| POST | `/bills/return` | admin, manager, pos |
| GET | `/locations` | all (auth) |
| POST | `/locations` | admin, manager |
| PATCH | `/locations/{id}` | admin, manager |
| POST | `/stock/adjust` | admin, manager, stock_entry |
| POST | `/stock/threshold` | admin, manager, stock_entry |
| GET | `/stock/alerts` | admin, manager, stock_entry |
| GET | `/stock/movements` | admin, manager, stock_entry |
| POST | `/stock/batches/create` | admin, manager, stock_entry |
| GET | `/stock/batches` | admin, manager, stock_entry |
| GET | `/stock/batches/next-number` | admin, manager, stock_entry |
| GET | `/stock/batches/{id}` | admin, manager, stock_entry |
| GET | `/vendors` | admin, manager, stock_entry |
| POST | `/vendors` | admin, manager, stock_entry |
| PATCH | `/vendors/{id}` | admin, manager, stock_entry |
| DELETE | `/vendors/{id}` | admin |
| GET | `/transfers` | admin, manager, stock_entry |
| POST | `/transfers/create` | admin, manager, stock_entry |
| POST | `/transfers/{id}/complete` | admin, manager, stock_entry |
| POST | `/transfers/{id}/cancel` | admin, manager, stock_entry |
| POST | `/transfers/{id}/delete` | admin, manager, stock_entry — **empty transfers only** (the handler refuses any transfer that still has items; since products are soft-deleted, transfer items now always remain, so transfers can no longer be emptied via product deletion) |
| GET | `/stats/dashboard` | all (auth) |
| GET | `/users` | admin, manager |
| POST | `/logs` | all (auth) |
| GET | `/logs` | admin |

Query params: `GET /stats/dashboard` accepts an optional `?shop_id=` — omit it for the all-shops aggregate (manager overview), pass a location ID for the per-shop stats page. Revenue figures are net of refunds: `bill_returns.refund_total` is subtracted in the period the return occurred, for the bill's shop. `GET /transfers` accepts optional `?status=`, `?from_location=`, `?to_location=` filters.

- **Writes are transactional.** `CreateBill`, `ReturnBill`, `DeleteBill`, `AdjustStock`, `CreateTransfer`, `CompleteTransfer`, `CancelTransfer`, `DeleteTransfer` run in `app.RunInTransaction`; the `system_logs` record is written inside the same tx (`txApp.Save`) so it rolls back with the operation. Logs older than 90 days are pruned at startup.
- **Stock integrity.** `stock_movements` is the audit source of truth. `sale`/`transfer_in`/`transfer_out` movements are written only by the billing/transfer handlers and `return` movements only by the billing return handler (`POST /bills/return`); `POST /stock/adjust` accepts only `purchase|adjustment`; thresholds are set only via `POST /stock/threshold`. There is now a DB-level unique index on `stock(product, location)`.
- **Product deletion is a soft delete** (`main.go`): deleting a `product` that is referenced by `stock`, `stock_movements`, `bill_items`, `bill_return_items`, or `stock_transfer_items` flags it `is_active = false` instead of removing it — history and revenue stats keep their references, and the record stays resolvable for lookups (barcode, stats joins). Unreferenced products are hard-deleted. Every active product list in the frontend filters `is_active = true` (catalog, POS, transfers, warehouse, inventory, shop stock); low-stock alerts also exclude inactive products. New products default to `is_active = true` via an `OnRecordCreateRequest` hook. Deleting a `location` referenced by stock, bills, or transfers is **blocked**.
- **Raw SQL** always uses `dbx.Params` binding — never string-concatenate user input. `services/stats.go` runs raw SQL for dashboard/low-stock queries; `services.NextBillNumber`/`NextTransferNumber` produce `INV-%04d`/`TRF-%04d` with retry loops on unique collisions (not gap-safe under concurrency — acceptable for single-store).
- `backend/pb_data/` holds live SQLite databases — never edit directly. `backend/pb_public/` is the built SPA served statically.
- `GET /users` (`handlers/users.go`) returns all users including email via `FindRecordsByFilter`, bypassing PocketBase's email-hiding for non-superusers.
- **Role restrictions on direct REST writes** (collection rules in `collections/schema.go`, enforced at the DB level independently of the custom handlers): `stock` `updateRule` is admin/manager only — `stock_entry` cannot `PATCH /api/collections/stock/records/{id}`; quantity changes must go through `POST /api/custom/stock/adjust`. `bill_items` `createRule` = pos/admin/manager and `stock_movements` `createRule` = admin/manager/stock_entry — direct REST inserts that bypass the handlers are rejected. `bills` `createRule` restricts `pos` to their `assigned_shop` (`@request.auth.role != 'pos' || shop = @request.auth.assigned_shop`); billing loads only that shop's stock and sends `shop_id` from `assigned_shop`. `manager`/`stock_entry` are otherwise unrestricted (any location, all transfer/stats routes; `assigned_shop` unused for them).

**Key business rules (shared by the Worker port; implementation in `worker/src/domain/`):**

- **SKU auto-generation** is client-side in `frontend/src/routes/stock/products/+page.svelte` (`generateSku()`): format `{CAT}-{NAME}-{NNNN}` — first 3 chars of the category name + first 3 chars of the product's first word (plus first 2 chars of a second word if present) + count of products in that category zero-padded to 4 digits. Auto-fills reactively while typing the name; any manual edit sets `skuIsAutoGenerated = false` and stops overwriting. DB-unique index `idx_products_sku`.
- **Barcode auto-generation**: 10-digit zero-padded integer strings (`"0000000042"`). Two paths with the same `MAX(CAST(barcode AS INTEGER)) + 1` logic: (1) at create time — if the user leaves barcode blank, the frontend queries `MAX(barcode)` from `products` and saves the increment; (2) on demand — `POST /api/custom/barcode/generate` for existing products, executed in the handler with a retry loop on unique collision. `GET /api/custom/barcode/{productId}` returns a Code128 PNG (300×80 px) from `services.GenerateBarcodePNG`. Partial unique index `idx_products_barcode WHERE barcode != ''`.
- **Product details (key-value attributes)**: stored as a JSON object in the `details` field (`{"Color":"Red","Size":"XL"}`). The products form renders a dynamic row list (key input + value input); rows with blank keys are silently dropped on save. Converted to/from `{ key, value }[]` in the frontend, saved as an object.
- **Purchase batches (multi-product stock entry)**: `POST /stock/batches/create` creates one `stock_batches` header + one `purchase` movement per line item in a single transaction, reusing `applyStockDelta` (the same atomic UPDATE-guard helper as `AdjustStock`). The batch label is resolved server-side: explicit `batch_number` wins, else `{Vendor} - {YYYY-MM-DD}` (`-2`, `-3`… on same-day collision via `services.VendorBatchLabel`), else auto `PUR-{YYYY-MM-DD}-{NNN}` (`services.NextBatchNumber`, MAX-suffix + retry loop on the unique `idx_batches_number`). The modal previews the label via `GET /stock/batches/next-number` but only sends it when the user manually overrides it (`batchNumberAuto` flag, mirroring SKU auto-gen). `stock_movements.batch` links purchase lines to the batch; deleting a vendor is blocked while batches reference it (handler + `main.go` hook).

### Frontend (`frontend/`)

- SvelteKit 3 (Svelte 5), static adapter (`fallback: index.html`), **runes mode enforced project-wide** via the `sveltekit({ compilerOptions })` plugin in `vite.config.ts`. Root `+layout.ts`: `prerender = true`, `trailingSlash = 'always'`.
- **Dynamic-param routes require a companion `+page.ts`** with `export const prerender = false; export const ssr = false;` (e.g. `/stats/[shopId]/`, `/billing/history/`); `/stats/overview` needs only `ssr = false`. Otherwise the static build fails.
- **Data flow**: pages use the `pocketbase` JS SDK against the Worker's PocketBase-compatible records API, or `customFetch('/api/custom/...')` from `src/lib/pb.ts`; form input is validated with zod `safeParse` + `firstError()`; lists render through the shared `DataTable` component.
- **Auth/state**: `pb.authStore` is the source of truth; `authStore.svelte.ts` exposes a reactive runes mirror (`getIsAuth()`); `accountStore.ts` persists multiple saved accounts in localStorage (`pl_accounts`) and switching accounts does a hard `window.location.href` navigation. `mapRole` maps backend role → frontend role (admin/manager/pos→billing/stock_entry→stock, default billing).
- **Printing** (`src/lib/print.ts`): `printReceipt(bill, settings)` and `printBarcode(product, settings)` follow a **four-step fallback chain**: (1) Flutter JS channel (`window.flutter_inappwebview.callHandler('FlutterPrint', ...)`) — fire-and-forget; (2) companion HTTP at `localhost:8765` — 800 ms availability probe, then POST; (3) QZ Tray raw (lazy `import('qz-tray')`, unsigned mode); (4) `window.open` + browser print dialog. `printBarcode` accepts a `copies` count; label/receipt HTML (and ESC/POS bytes for the QZ path) are built client-side.
- **PWA is hand-rolled**: `vite-plugin-pwa` with `injectRegister: null` (the static adapter re-processes HTML, so auto-injection never runs); the manifest `<link>` and `<script src="/registerSW.js">` are hardcoded in `app.html`. Workbox rules (`vite.config.ts`): `products|categories|locations` → StaleWhileRevalidate (5 min — reference data, safe to serve stale), `stock` → **NetworkOnly** (quantities must be live to prevent overselling at POS) and `/api/custom/*` → **NetworkOnly** (billing writes, transfers, stats — stale financial data is misleading). The billing page disables checkout when offline; `OfflineIndicator.svelte` shows a fixed-bottom banner on all routes via the root layout.
- `PB_URL` = `VITE_PB_URL` when set and not `/`, else `window.location.origin` (same-origin). Always import it from `pb.ts`, never re-derive. For local frontend development against the local Worker use `VITE_PB_URL=http://localhost:8787`; production builds use `VITE_PB_URL=/`.

### Companion app (`companion_app/`)

- Flutter app `pocketledger_print` v1.2.1+3, two tabs: **App** (`web_screen.dart`, `flutter_inappwebview` WebView of the PocketLedger URL) and **Settings** (`home_screen.dart`).
- **Dual print path**: (a) WebView JS channel `FlutterPrint` → direct USB/TCP print from Dart; (b) shelf HTTP server on `127.0.0.1:8765` (port from `SettingsService.serverPort`) with `GET /status` (`{ok: true, version}`), `POST /print/barcode`, `POST /print/receipt`. On Android the server is kept alive by an **opt-in** foreground service (`background_service_enabled` pref, default off); desktop auto-starts the server on launch.
- **Printer connections** are a sealed type: `UsbConnection(path)` or `TcpConnection(ip, port)`. Auto-discovery per platform (30 s retry, persisted in SharedPreferences): Linux CUPS `lpstat -v` → `/dev/usb/lp*` → TCP 9100; Android TCP 9100 only. Label printer in SoftAP mode (`192.168.4.1`) → `DiscoveryStatus.softAp` (shows "Configure WiFi" instead of "found").
- **Windows printing detail**: detection uses `Win32_Printer` (matches the display *name* against `3230`/`rp3230` for receipt, `lp46`/`dlite` for label — not the USB port name); raw bytes go through the Win32 spooler API (`OpenPrinterA`/`WritePrinter` in `winspool.drv`) invoked via a temp PowerShell script using `Add-Type` P/Invoke, because `copy /b` to USB port names fails silently on modern Windows. Printers must be pre-installed first (Settings → Printers & scanners → Add device, "Generic / Text Only" driver, name containing `TVS RP 3230` / `TVS LP 46`). `WorkOffline=true` printers are skipped; `Get-PnpDevice` is logged for diagnostics when nothing matches.
- **Label printing** (`tspl_printer.dart`, TSPL): templates `small` (40×20mm), `standard` (50×30mm, default), `large` (60×40mm); `printBarcode(...)` takes `template`, `copies` (clamped 1–100), `logoBase64` (PUTBMP), `showSku`/`showPrice`; prepends `SET RIBBON ON|OFF` for thermal-transfer vs direct thermal (`SettingsService.thermalTransfer`, TSPL-only — no ESC/POS equivalent). The template is read from `SettingsService.instance.labelTemplate` — a `label_template` body field on `/print/barcode` is **ignored**.
- **Receipt printing** (`escpos_printer.dart`, ESC/POS): 80mm receipt — logo raster, header (shop name/address/phone/GST), items table, totals, payment method, customer block, footer, full cut. Non-ASCII characters render as `?`.
- **WiFi wizard** (`wifi_config_screen.dart`) connects the label printer to the office network. Sequence: (1) auto-switch device WiFi to `DEFAULT_AP_CB8F29` (password `12345678`) — `wifi_iot` on Android (API 29+ `WifiNetworkSpecifier` bind, doesn't change system WiFi), `nmcli dev wifi connect` on Linux (≤30 s), `netsh wlan` profile on Windows; skips to step 2 if already in `softAp`, falls back to manual instructions if the switch fails; (2) poll `192.168.4.1:80` until reachable, then `GET /` and `GET /scanap` (`{state: 0, wifilist: [{ssid, mac}]}`), capturing any `Set-Cookie` headers from both responses into `_sessionCookie`; (3) SSID dropdown + password field; (4) **`POST /connap` via a raw `dart:io` Socket** — Dart's `HttpClient` lowercases header names and the ESP firmware parser is case-sensitive, so the socket sends exact-case headers (`Content-Type: application/json`, `X-Requested-With: XMLHttpRequest`, `Accept: application/json, text/javascript, */*; q=0.01`, `Origin: http://192.168.4.1`, `Referer: http://192.168.4.1/pages/wifi/station.html`, `Connection: close`, plus the relayed `Cookie`). Body is form-encoded despite the JSON content type (firmware quirk), values sent raw/unencoded: `ssid=X&pwd=Y&bssid={mac}&autoconn=undefined` — `autoconn=undefined` is a **literal string** (the reference `station.html` has no radio wired to `autoconn`; sending `0`/`1` triggers extra firmware validation → 400); `bssid` from `/scanap`'s `mac` (empty string if absent). Response `{state: 0|1, error_code: 400|406|500|600}`: `state` is the success flag (0 = ok), `error_code` 400 = bad params, 406 = wrong request type, 500 = server error, 600 = wrong password. (5) success screen: in auto mode "Done" fires `WifiSwitcher.reconnect()` fire-and-forget and triggers `scanBarcodeNow()`; discovery's 30 s retry picks up the printer's new IP after WiFi settles; in manual mode the user switches back first. (6) on POST failure: shows the sent payload and raw response for debugging, plus a selectable fallback URL `http://192.168.4.1/pages/wifi/station.html` for manual browser config.
- **Update service** (`update_service.dart`): GitHub releases filtered by tag `^v\d+\.\d+` (companion releases; backend uses `backend-v*`) — never tag a companion release `backend-v*`.
- **Windows self-update installer**: the Windows release zip ships `install.bat` + `install.ps1` (from `companion_app/scripts/windows/`, copied into the build by `build-companion.yml`). Both install to `%USERPROFILE%\apps\pocketledger` (`C:\Users\<you>\apps\pocketledger`), removing the previous install folder + desktop shortcut and recreating the shortcut. `install.ps1` accepts `-ZipPath` (use a local archive instead of downloading); it stops a running `pocketledger_print.exe`, swaps the folder, recreates the shortcut and relaunches the app, and on failure appends to `%TEMP%\pocketledger-install-error.log`. In-app (Windows): the Settings update banner's "Install Update" button runs `UpdateService.installWindowsUpdate` — downloads the zip to temp (via the `archive` package), extracts `install.ps1`, runs it hidden via PowerShell with `-ZipPath`, streams status lines to the banner, and the installer terminates the app mid-call on success (the awaited exit code never resolves).

## Data Model

Durable Object SQLite tables (16; schema in `worker/migrations/0001_init.sql`, API metadata in `worker/src/pb-schema.ts`, serialized PocketBase reference in `backend/pb_schema.json`):

| Collection | Purpose |
|---|---|
| `locations` | Warehouse and shop locations (`type`: warehouse\|shop, `is_active`) |
| `users` | Extended PocketBase auth with `role` and `assigned_shop` (RelationField → locations, pos users only) |
| `categories` | Product categories |
| `products` | Product catalogue (SKU, barcode, prices, tax rate, `details` JSON object for key-value attributes, `is_active` — false = soft-deleted, hidden from all active lists) |
| `stock` | Current quantity per (product, location) pair + low-stock threshold |
| `vendors` | Suppliers for purchase batches (name, phone, address, note) |
| `stock_batches` | Purchase batch header (`batch_number` PUR-{date}-{NNN} auto or `{Vendor} - {date}` label, vendor, location, item_count, total_quantity) |
| `stock_movements` | Audit log of every stock change (`type`: purchase\|adjustment\|sale\|transfer_in\|transfer_out\|return), scoped to a `location`; purchase lines carry a `batch` relation + `reference` = batch label; sale/return reference the bill number |
| `stock_transfers` | Transfer header (`transfer_number` TRF-XXXX, from/to locations, `status`: pending\|completed\|cancelled) |
| `stock_transfer_items` | Line items per transfer (product snapshot, quantity) |
| `bills` | Invoice header scoped to a `shop` (RelationField → locations); `payment_method` includes `credit` |
| `bill_items` | Line items per bill (price snapshot at sale time) |
| `bill_returns` | Return header (bill, shop, payment method snapshot, `refund_total`, note) — the audit record for partial/full bill returns; revenue stats subtract its refunds |
| `bill_return_items` | Return line items (bill_item/product snapshots, returned quantity, `line_total`/`tax_amount`/`refund_amount`) — one per returned sale line, used to cap further returns per line |
| `print_settings` | Singleton — shop info, receipt/label template toggles, QZ Tray printer names, logo |
| `system_logs` | Application-level event log (INFO/WARNING/ERROR); pruned after 90 days |

**Indexes** (created by the Worker migrations): unique `idx_products_sku`, partial unique `idx_products_barcode WHERE barcode != ''`, unique `idx_stock_product_location` on `(product, location)`, `idx_movements_product_location` on `(product, location DESC)`, `idx_bills_shop_created` on `(shop, created DESC)`, unique `idx_bills_number`, unique `idx_transfers_number`, unique `idx_batches_number`, `idx_batches_location_created` on `(location, created DESC)`, `idx_logs_created` on `(created DESC)`.

Stock is keyed by `(product, location)`; uniqueness is now enforced by the DB index, and `CompleteTransfer` does update-first with a unique-mask insert for the destination stock row (returns 422 if the source has insufficient quantity).

## Key Directories

| Path | Purpose |
|---|---|
| `worker/` | **Current production backend.** Hono Worker, `LedgerDO`, migrations, records shim, backups/restore, tests and deploy scripts |
| `frontend/build/` | Built PWA served by the Worker's `ASSETS` binding |
| `backend/` | Archived Go/PocketBase app (branch `old-go-backend`); kept for reference, not deployed |
| `backend/pb_data/` | Archived PocketBase databases — do not edit |
| `frontend/src/lib/` | `schemas.ts` (single source of truth for all types), `pb.ts` (client + `customFetch` + `mapRole`), `print.ts`, `accountStore.ts`, `authStore.svelte.ts`, `components/` (shared UI) |
| `frontend/src/routes/` | Pages by role: `/admin`, `/manager`, `/billing`, `/stock`, `/stats` |
| `companion_app/lib/` | Flutter app: `screens/` (web, settings, wifi wizard), `services/` (discovery, connections, TSPL, ESC/POS, print server, update, wifi switcher) |
| `docs-site/src/content/docs/` | 17 Starlight docs pages (installation, user-guide, printers, troubleshooting) |
| `docs/` | Migration records, phase verification, follow-ups, companion setup guides |
| `.github/workflows/` | 3 workflows: `release.yml` (legacy Go backend), `build-companion.yml`, `docs.yml`; Worker deploys are manual |
| `temp/` | Ignored scratch, local fixtures, secrets, and final snapshots — never commit |
| `printer_ui/` | Reference label-printer firmware web UI (gitignored) |

## Development Commands

### Worker + frontend (current)

```bash
# Build the SPA for same-origin serving
cd frontend && npm ci && npm run check && VITE_PB_URL=/ npm run build

# Local Worker + local SQLite Durable Object on :8787
cd ../worker
bash scripts/reset-local.sh
npm run dev

# Separate shell: import fixture and seed accounts
node scripts/import-snapshot.mjs --url http://127.0.0.1:8787 --token local-import-token
WORKER_URL=http://127.0.0.1:8787 IMPORT_TOKEN=local-import-token node scripts/seed-users.mjs
```

For hot-reload frontend development, run the local Worker on `:8787` and Vite on
`:5173` with `VITE_PB_URL=http://localhost:8787`. Manual deploy commands are in
the Testing section below.

The root `Makefile` and `backend/` targets are legacy Go-only commands; they are
not part of the current deployment path.

### Frontend only

```bash
cd frontend && npm run check       # svelte-check + tsc — frontend's automated QA gate
cd frontend && npm run check:watch
cd frontend && npm run build
```

### Archived Go backend only

```bash
# Reference/debugging only; not deployed
cd backend && go mod tidy && go build -ldflags="-s -w" -o backend .
cd backend && ./backend serve      # PocketBase on :8090
```

### Companion app

```bash
cd companion_app && flutter analyze           # runnable; not wired into CI
cd companion_app && flutter test              # runs the one (stale) widget test
```

Builds are manual via GitHub Actions (`build-companion.yml`, inputs: `version` + `build_android`/`build_windows`/`build_linux`): `flutter create . --no-pub` regenerates platform boilerplate, `git checkout -- lib/ pubspec.yaml` restores app code, `patch_manifest.py` injects permissions, then builds APK / Windows exe + MSIX / Linux tar.gz.

### Docs site

```bash
cd docs-site && npm run build     # outputs docs-site/dist/
cd docs-site && npm run dev       # dev server at localhost:4321/PocketLedger
```

## Code Conventions & Common Patterns

### Backend (Go)

- **Handler shape**: one file per domain (`handlers/`), each exporting a closure `func(app core.App) func(*core.RequestEvent) error`; `main.go` binds it to a route with role middleware.
- **Idempotent schema**: every schema change goes through the `ensure*` two-branch pattern in `collections/schema.go` — existing-collection upgrade branch AND fresh-install branch, plus back-fill in `EnsureDefaultLocations` when needed.
- **Transactions**: all stock/bill/transfer writes use `app.RunInTransaction`; system-log records go inside the tx.
- **`dbx.Params` for all raw SQL**; `services/` must stay HTTP-free (pure logic operating on `app`/DB).
- **Role enforcement** via `middleware.RequireRole(...)` chained after `apis.RequireAuth()` — never trust the client to scope data.

### Worker (Cloudflare)

- **Normal deploys preserve data.** `wrangler deploy` replaces code/assets; the `LedgerDO` named `main` keeps its SQLite storage as long as the Worker name, `LedgerDO` class, binding and `DO_NAME` stay unchanged. Frontend-only deploys never touch the DO.
- **Schema changes are numbered migrations.** Add `worker/migrations/0002_*.sql`, import it in `worker/src/ledger-do.ts`, and append it to `MIGRATIONS`. Never edit an applied migration; `_migrations` will skip it. Update `src/pb-schema.ts` and `PUBLIC_TABLES` when tables/fields are added.
- **Migrations run on DO start** under `blockConcurrencyWhile`. Default code-update strategy is deferred up to 5 minutes; use `--durable-objects-code-update-mode immediate` for a maintenance-window schema deploy. Verify via `/api/admin/health`.
- **Renaming/deleting** the Worker, DO class, or `DO_NAME` creates a new storage identity; the old data is not carried over automatically.

### Feature workflow and environments

`master` is production code. Use a feature branch, test locally, deploy staging
manually, rehearse migrations against a production-shaped backup, then deploy
production manually. There is no GitHub–Cloudflare auto-deploy.

| Environment | Worker | Data |
|---|---|---|
| Production | `pocketledger` → `mygarments.yzlabs.dev` | Real store data, persistent DO |
| Staging | `pocketledger-staging` → `plstaging.yzlabs.dev` | Disposable test data, persistent DO |
| Rehearsal | `pocketledger-rehearsal` | Disposable production-shaped restore target |
| Local | `wrangler dev` → `:8787` | `temp/phase1/wrangler`, fully disposable |

Rules:

- **Never write test data to production.** Production may receive only the
  intended initial import, real staff accounts, and real sales. Use the
  read-only smoke suite there.
- **Full contract suite is local-only.** It mutates data and is unnecessary on
  staging or production.
- Normal code deploys preserve DO data. A frontend-only deploy touches only
  assets. Backups are required before schema changes, not for ordinary deploys.
- **Staging** is for functional/deployment checks. Its data can be stale and
  is not a substitute for a production-shaped migration test.
- **Rehearsal** is disposable. To test a migration against real data:
  1. take a current production backup;
  2. delete/recreate the rehearsal Worker (requires owner approval);
  3. restore the production backup into the empty rehearsal DO;
  4. deploy the feature code to rehearsal;
  5. verify `/api/admin/health`, migration results, reconciliation and smoke.
- **Production deploy:** take a fresh export, deploy during a maintenance
  window, verify `/api/admin/health` migrations and run read-only smoke. For a
  schema deploy that must not wait for the default 5-minute deferred update,
  use `wrangler deploy --durable-objects-code-update-mode immediate`.
- **Schema changes** require a new numbered migration and matching
  `pb-schema.ts` / `PUBLIC_TABLES` updates. Never edit an applied migration.
  Test the migration against a restored production backup before production.
- **Destructive operations** — deleting/recreating rehearsal, restoring over
  production, deleting Workers/namespaces — require explicit owner approval.
- Keep `README.md`, `AGENTS.md`, `worker/README.md`, docs-site pages and
  `docs/migration-followups.md` current when behavior or deployment changes.

### Frontend (TypeScript/Svelte)

- **Single source of truth for types**: `src/lib/schemas.ts` — zod collection schemas (snake_case, matching the Worker's `worker/src/pb-schema.ts` and `backend/pb_schema.json` reference), `z.infer<>` TS types, form input schemas, `firstError()`. Don't define record types elsewhere.
- **Form pattern**: `const parsed = XFormSchema.safeParse({ ...formValues }); if (!parsed.success) { errorMsg = firstError(parsed.error); return; }` then use `parsed.data`. `z.coerce.number()` handles `<input type="number">` strings. API responses are typed via `z.infer<>` but never runtime-parsed.
- **Shared UI primitives** (`src/lib/components/`): `DataTable.svelte` — generic `<T>` table with 3-state column sorting, built-in client pagination (`pageSize` default 25) or server pagination via `externalPage`/`externalTotalPages`, `cell`/`empty` snippets, `rowClass`, `onrowclick`. `ImprovedSidebar.svelte` — role-aware nav (menu per role, read once at init), desktop collapsible (80/260px), mobile top-bar/drawer, hosts `AccountSwitcher` + `LogoutDialog`. `FluidLayout` (content wrapper, `maxWidth` prop), `Input` (floating label), `RowsPerPageSelector`. `Pagination.svelte` exists but is currently unused — prefer `DataTable`'s built-in pagination.
- **Runes**: Svelte 5 runes mode is enforced — write `$state`/`$derived`/`$props`, no legacy reactivity. Reactive auth goes through `authStore.svelte.ts`; non-reactive multi-account data through `accountStore.ts`.
- **API calls**: `pb` singleton for collection CRUD, `customFetch('/api/custom/...')` for custom routes (injects auth token). `import { PB_URL } from '$lib/pb'`.
- **Printing**: always go through `print.ts` — never re-implement the fallback chain.

### Companion app (Dart/Flutter)

- **Sealed connection type** `PrinterConnection` (`UsbConnection`/`TcpConnection`) — printer services accept it and dispatch transport internally.
- **Singletons**: `SettingsService` (SharedPreferences-backed prefs incl. `label_template`, `thermal_transfer`, `server_port`), `PrinterDiscovery` (ChangeNotifier).
- **Firmware constraints**: raw sockets with exact header casing for the ESP-based printer; keep the wizard's request format in sync with `printer_ui/192.168.4.1/` reference.
- **Don't add an ESC/POS print-mode command** — thermal-transfer switching is TSPL (`SET RIBBON`) only.

## Important Files

| File | Why it matters |
|---|---|
| `worker/src/index.ts` | Hono routes, auth middleware, admin/import/backup routes, scheduled handler |
| `worker/src/ledger-do.ts` | Durable Object SQL, migrations, transactions, import/restore, export |
| `worker/src/records.ts` | PocketBase-compatible records/file API and rules |
| `worker/src/domain/billing.ts` | `CreateBill`/`ReturnBill`/`DeleteBill` transactional logic |
| `worker/migrations/0001_init.sql` | Initial DO schema; add new numbered migrations, never edit applied ones |
| `worker/src/pb-schema.ts` | Collection metadata, API fields, rules and relations |
| `backend/main.go` | Archived Go route registrations and hooks |
| `backend/collections/schema.go` | Archived Go schema bootstrap |
| `backend/handlers/billing.go` | Archived Go billing implementation, kept as reference |
| `frontend/src/lib/schemas.ts` | Single source of truth for all types/forms |
| `frontend/src/lib/pb.ts` | `PB_URL`, `pb` singleton, `customFetch`, `mapRole` |
| `frontend/src/lib/print.ts` | 4-step print fallback chain (889 lines) |
| `frontend/src/lib/components/DataTable.svelte` | Standard table/pagination component |
| `frontend/vite.config.ts` | SvelteKit config (adapter, runes, `$lib` alias) + PWA/Workbox offline strategy |
| `frontend/src/app.html` | Manual PWA manifest/registerSW wiring |
| `companion_app/lib/services/tspl_printer.dart` | TSPL label printing (templates, copies, ribbon mode) |
| `companion_app/lib/services/escpos_printer.dart` | ESC/POS receipt printing |
| `companion_app/lib/services/printer_discovery.dart` | Per-platform printer auto-detection |
| `companion_app/lib/services/wifi_config_screen.dart` | Label-printer WiFi wizard (firmware quirks) |
| `Makefile` | Legacy Go build orchestration; current builds use frontend + Worker commands |
| `.github/workflows/release.yml` | Legacy Go backend release (tag convention `backend-v*`) |
| `docs-site/astro.config.mjs` | Docs site config, sidebar, AI footer override |
| `entrypoint.sh` | Archived container entrypoint |

## Runtime/Tooling Preferences

- **Go**: archived. `go 1.26.5` and PocketBase `v0.39.9` remain only for the `old-go-backend` reference.
- **Node**: **no version pin** anywhere (no `.nvmrc`/`engines`). Target Node 22+; Worker CI and docs currently use Node 22/24.
- **Package manager**: **npm only** (committed lockfiles; no bun/yarn/pnpm). `frontend/.npmrc` sets `legacy-peer-deps=true` (Vite 8 peer deps) and `engine-strict=true`. `package.json` `overrides` patch CVEs in transitive deps (`serialize-javascript`, `brace-expansion`, `dompurify`, `fast-uri`, `glob`, `minimatch`, `source-map-js`) — add new deps with these constraints in mind.
- **Flutter**: `stable` channel, SDK `>=3.3.0 <4.0.0`; `pubspec.lock` committed (CI caches keyed on it).
- **Frontend stack**: Svelte 5.59, SvelteKit 3.4, Vite 8.3, Tailwind v4 (theme in `src/styles/theme.css`), zod 4, pocketbase client, chart.js + svelte-chartjs, lucide-svelte, date-fns, qz-tray (lazy), @zxing/browser + @zxing/library (both installed explicitly — npm won't auto-install the peer dep), canvas-confetti, clsx, tailwind-merge.
- **CI**: workflows remain for the archived Go backend, companion app and docs. Worker deploys are manual (`npm run deploy:staging` / `npm run deploy` / `npm run deploy:rehearsal`); no GitHub–Cloudflare connection. No contract suite runs in CI.
- **Camera barcode scanning** (`BarcodeScanner.svelte`) needs HTTPS or `localhost`; `@zxing/browser` is iOS-only fallback (Android uses native `BarcodeDetector`).

## Testing & QA

- **Worker is production; Go is the archived reference.** The parity tests live in `worker/test/` and are the only real automated suite. The Go implementation is preserved on `old-go-backend` and below `backend/`; it is not deployed. There are zero Go `_test.go` files. `companion_app/test/widget_test.dart` is a stale Flutter template counter test that does **not** run against current `lib/`.
- **Contract suite** (`worker/test/contract`, 117 tests) drives any PocketBase-compatible HTTP endpoint via `PB_URL`: every custom route, collection rule, auth flow, file upload, barcode, stats query, and error envelope. It is mutating and must run against a disposable **local Worker** fixture, not staging or production.
- **Phase 2 suite** (`worker/test/phase2`, 21 tests) covers the rewritten custom handlers, role matrix, transaction rollbacks, refund math, and concurrent last-unit billing. Run it against the same local fixture.

### Local Worker fixture

Stop any running local Worker first, then:

```bash
cd worker
bash scripts/reset-local.sh

# Terminal 1 — local Worker + Durable Object on :8787
npm run dev

# Terminal 2 — import the sanitized snapshot, seed accounts, run tests
node scripts/import-snapshot.mjs --url http://127.0.0.1:8787 --token local-import-token
WORKER_URL=http://127.0.0.1:8787 IMPORT_TOKEN=local-import-token node scripts/seed-users.mjs
PB_URL=http://127.0.0.1:8787 npm run test:contract
PHASE2_URL=http://127.0.0.1:8787 npm run test:phase2

# Optional read-only check (also the cutover smoke):
PB_URL=http://127.0.0.1:8787 npm run test:smoke
```

- `scripts/reset-local.sh` deletes `temp/phase1/wrangler`; it does not touch `backend/pb_data/`.
- The local Worker uses `workerd` and a local SQLite-backed Durable Object, so it exercises the same code and SQL as Cloudflare. It does not enforce Cloudflare's row-read/write limits or exercise real bindings.
- `scripts/seed-users.mjs` also creates `Test Shop Two`, which the cross-shop contract tests require.
- The contract suite defaults to `http://127.0.0.1:18090` when `PB_URL` is unset. That is the **Go reference**, used only to validate the suite/goldens: `npm run reference:start`, then `npm run test:contract`.
- The Phase 2 suite uses `PHASE2_URL` and defaults to `http://127.0.0.1:8787`.
- Change goldens only for a deliberate contract change: `UPDATE_GOLDEN=1 npm run test:contract:update`. Goldens live in `worker/test/contract/golden/`; inspect them for customer data before committing.

### Staging vs production

| Test / check | Where | Notes |
|---|---|---|
| Contract suite (117) | Local Worker | Functional parity; resettable data; no Cloudflare row budget |
| Phase 2 suite (21) | Local Worker | Same fixture |
| Contract against Go reference | Local Go/PocketBase `:18090` | Golden verification only |
| Read-only smoke (6 tests) | Staging or production | `PB_URL=https://… npm run test:smoke`; login each role, lists, dashboard, print settings/logo, barcode PNG; no writes |
| Final snapshot rehearsal | Rehearsal Worker | Import snapshot, seed test users, reconcile, then `PB_URL=… npm run test:smoke` |
| Maintenance/R2 check | Staging | `POST /api/admin/maintenance`; verify the R2 key and export size |
| Assets/SPA/PWA/device | Staging | HTTPS, deep links, service worker, camera, companion prints, QZ Tray |
| Full contract suite | **Never production** | Mutates data and can exhaust the account's DO limits |
| Full contract suite on staging | Exception, not routine | Use only a disposable fixture; it consumes the account-wide DO row-read budget |

No contract test requires staging. Staging is only for deployment-level and browser/device checks.

The importer skips `users`. Production accounts must reuse the snapshot's user IDs (`users-template.mjs` + `provision-users.mjs`) or `created_by` references dangle and POS historical bills disappear. `SMOKE_ACCOUNTS_FILE` supplies real role credentials to `test:smoke`; never seed test users in production.

- **Do not run the full contract suite against staging as routine CI.** It creates records and performs full-table count/dashboard scans. The account is now Workers Paid, so the old 5M/day free-tier outage is no longer the constraint, but the suite is still mutating and unnecessary on staging.
- Staging is for deployment acceptance, not functional parity: real TLS/domain, Workers Assets, encrypted secrets and bindings, real R2/cron, platform limits, cold starts, PWA/browser behaviour, and device printing. The contract suite cannot verify any of those.
- Production is never a test target. Do not run mutating tests or full-table reports against it during store hours.
- The Cloudflare account is on Workers Paid. Keep the full suite off staging anyway; the suite is mutating and adds no deployment coverage.

### Other QA gates

- `cd frontend && npm run check` (svelte-check/tsc, strict) and `npm run build` (catches prerender/dynamic-route breakage).
- Archived Go reference only: `cd backend && go build ./...` + `go vet ./...`.
- `cd worker && npm run typecheck`; `npx wrangler deploy --dry-run` validates bundle/bindings.
- `cd companion_app && flutter analyze`.
- **Worker deploys are manual** from `worker/` after frontend check/build and Worker typecheck: `npm run deploy:staging` (`plstaging.yzlabs.dev`), `npm run deploy:rehearsal` (`pocketledger-rehearsal.adithyaselvam1102.workers.dev`, empty DO for the final snapshot), or `npm run deploy` (`mygarments.yzlabs.dev`). There is no GitHub–Cloudflare integration and no deploy workflow.
- **Backups are restorable.** Admin-only `/admin/backups` lists/creates/downloads R2 NDJSON backups and restores one in place with a typed `RESTORE` confirmation, a `pre-restore-*` safety export, blocked writes during staging, and one atomic transaction. `scripts/restore-export.mjs` restores into an empty Worker/DO. Both include users and password hashes. Same-DO time travel uses Durable Object SQLite PITR (30 days).
- **UI and printing remain manual**: local Worker + frontend (or staging/production) plus a real browser/companion device for billing → stock deduction, transfers, receipt/label printing, camera scanning, and PWA updates.
- If adding tests: use the local Worker fixture for Worker code; the archived Go handlers can use a temp PocketBase app (never `backend/pb_data/`). The companion app's `HomeScreen`/`WebScreen` are not widget-test-friendly as written.
