# PocketLedger migration plan: PocketBase/Go on a VPS to Hono on Cloudflare

> **Status: COMPLETE (2026-11-27).** Production is
> `https://mygarments.yzlabs.dev` on the Cloudflare Worker + `LedgerDO`.
> `master` is the Worker codebase; the old Go/PocketBase implementation is
> archived on `old-go-backend`. The VPS/PocketBase system is stopped. The final
> snapshot is preserved in `temp/snapshots/` and R2
> `snapshots/final-2026-11-27/`. The sections below are the historical runbook,
> not pending work.

Audience: coding agents working in this repo, and the owner.
Written 2026-11-22 from a review of the repo at commit `a3a1bfb`.
Companion docs: `AGENTS.md` (repo conventions), `worker/src/pb-schema.ts` and `worker/migrations/` (current schema), `backend/pb_schema.json` (archived PocketBase reference), `FRONTEND_BACKEND_API_CONTRACT.md` (exact frontend↔backend contract).

Revision 4 (2026-11-27): migration completed and production cut over; branch layout and final snapshot/backup locations recorded above. Revision 3 (2026-11-22): owner decisions — barcode stays PNG (SVG rejected), no fallback host/rollback, `temp/testDB/` is the test fixture, DO implementation first with external DB evaluated only after latency. Revision 2: corrected from a second review of the API contract and the PocketBase JS SDK 0.26.8 — filter operators, `getFullList` paging, record metadata, file-route access, JSON serialization, device tests, and added follow-ups.

---

## 0. Ground rules (every agent, every task)

1. **Parity first.** Port behavior exactly, including the error strings the UI displays. Anything you would improve goes into `docs/migration-followups.md`, not into the port.
2. **Never touch the live system.** Work only on a copy of `pb_data`. Never commit it: it contains customer names and phone numbers. Before anything else, add `pb_data/`, `snapshots/`, `*.db` and `.dev.vars` to `.gitignore`.
3. **The frontend stays as-is.** `frontend/` must build unchanged and the Flutter companion app must keep working. Any frontend edit must be justified in section 6 first (currently none is expected).
4. **Each phase ends with a gate.** Do not start the next phase until the gate is green and the owner has said go.
5. **Verify Cloudflare specifics against current docs before coding** (links in section 9). Do not rely on memory; the platform changes.
6. `AGENTS.md` conventions still apply: npm only, parameterised SQL only, domain logic stays free of HTTP types.
7. No new dependency without a one-line justification in the PR description. Workers bundle size and CPU time matter.
8. The Go handler is the specification. When this document and the Go code disagree, the Go code wins, then fix this document.

---

## 1. Verdict and locked decisions

The rewrite is feasible. The backend is about 3,800 lines of Go (30 custom routes, 16 collections, 4 hooks). The frontend never uses realtime and uses only a narrow slice of PocketBase's query language. The Flutter app never calls the backend API at all (printing goes through the WebView JS channel), so the only thing it needs is its stored URL setting changed on each device (see D6).

The real difficulty is **not** the handlers. It is (a) transactions and (b) the roughly 60 direct `pb.collection(...)` calls in 20 frontend files (plus 38 `customFetch` calls in 15 files).

| # | Decision | Choice | Why |
|---|---|---|---|
| D1 | Database and transactions | **Hono Worker + one SQLite-backed Durable Object (`LedgerDO`, single instance named `main`) as the database.** All writes are methods on the DO using `ctx.storage.transactionSync`. **Implement on the DO first; evaluate Neon/Supabase only after WP-4.7 latency is measured.** Do not switch the database mid-port. | Every money/stock handler is read, decide, write, roll back on failure. `transactionSync` rolls back when the callback throws, so handlers port almost line by line. D1 only offers `db.batch()` with statements prepared up front, so each handler would have to be redesigned as pure SQL (CHECK constraints, subselects, triggers). That is where parity bugs would hide. A single DO also serialises writes, which removes the retry-on-collision loops. Point-in-time recovery (30 days) comes included. |
| D2 | Frontend compatibility | **PocketBase-compatible shim** for the exact subset the frontend uses (section 5, phase 3). Frontend unchanged. | Decouples "move infrastructure" from "refactor UI". Testable by replaying recorded calls against both backends. Typed endpoints can replace the shim screen by screen later. |
| D3 | Auth | JWT HS256 with a **5-day** expiry (must contain `exp` because the PB JS SDK reads it for `authStore.isValid`). Passwords hashed with PBKDF2-SHA256, 100,000 iterations via WebCrypto. **Users are re-created, not migrated;** production provisioning preserves the source IDs and sets new passwords. | PocketBase stored bcrypt hashes, which the Worker does not verify. Preserving IDs keeps `created_by` references and POS bill scoping intact; new passwords are set at cutover. |
| D4 | Files | Only `print_settings.logo` is real (<= 512 KB). Store as a BLOB in a `files` table inside the DO. Serve at `/api/files/{collectionId}/{recordId}/{filename}`. Ignore the `thumb` query param. Drop `products.image` (never used by the UI). **This route must be readable without an `Authorization` header**: the settings preview loads the logo via `<img src>` (`manager/print-settings/+page.svelte:104,166`), while `print.ts:50-54` fetches it with a token. Make this one route public (a shop logo is not sensitive), or return `logo_base64` in the settings payload. Do not require auth. | No R2 needed for one file; it is included in PITR and exports. |
| D5 | Barcode | `GET /api/custom/barcode/{productId}` returns **Code128 PNG** (`Content-Type: image/png`, 300×80), generated by the Worker's pure-TS encoder. **SVG is rejected by the owner.** | Go's PNG generator cannot run on Workers, but the HTTP contract stays identical. The Flutter print path builds TSPL natively and never calls this endpoint. The product modal and QZ/`window.open` fallbacks both consume the PNG blob. No client-side fallback was needed. |
| D6 | Hostname | **The hostname changes, once.** The current `*.duckdns.org` name cannot be attached to a Worker (Custom Domains need a zone you own on Cloudflare; see section 9). **Owner decision 2026-11-26: staging is `https://plstaging.yzlabs.dev`; production is `https://mygarments.yzlabs.dev` on the owner's `yzlabs.dev` Cloudflare zone. No `workers.dev` production URL.** | Every device needs a one-time change: the Flutter app's URL setting (`SettingsService.pocketledgerUrl`, stored per device), re-opening or re-installing the PWA, and logging in again (the PWA's saved accounts in `localStorage` are per origin, so they do not carry over). **Owner decision 2026-11-22: no fallback host.** The old URL is gone when the VPS expires; cut over only after all gates are green. |
| D7 | Data formats | Storage keeps PocketBase's SQLite representation: UTC timestamps as `YYYY-MM-DD HH:MM:SS.mmmZ` TEXT, 15-char `[a-z0-9]` ids, booleans INTEGER 0/1, JSON columns TEXT. **API serialization must match PocketBase, not SQLite:** booleans are JSON `true`/`false`, JSON columns are parsed objects/arrays, ids remain strings. Preserve ids and `created` on import. | The stats SQL (`DATE(created)`, `strftime`) keeps working. The frontend compares booleans by identity (`verified !== false`, `show_customer_info !== false`, `is_active !== false`); returning `0`/`1` silently flips those checks. `products.details` is consumed with `Object.entries`. |
| D8 | Backups | DO point-in-time recovery (30 days) plus a nightly NDJSON export to R2 via a Cron Trigger, plus a manual admin export endpoint. Admin UI `/admin/backups` lists/creates/downloads backups and restores one in place with a typed confirmation, safety export and atomic replace. `restore-export.mjs` restores into an empty DO. Both include users and PBKDF2 hashes. The 2026-11-22 backup is the current test fixture (`temp/testDB/`). | Never a single copy of the client's data; a backup is only useful if it can be restored. |

---

## 2. What PocketBase does today, and what replaces it

| PocketBase feature | Used? | Replacement |
|---|---|---|
| REST records API (`/api/collections/{c}/records`) | Yes. getFullList, getList, getOne, create, update, delete. About 60 call sites, 20 files. | Shim (phase 3) |
| Filter language | `=`, `!=`, `>`, `>=`, `<`, `<=`, `~` (LIKE), `&&`, string/bool/number literals, `field != ""`. Values are interpolated by the client (e.g. `bill = "${id}"`). `~` is used by bill-history search (`bill_number ~ "…"`); `>=`/`<=` by manager dashboard and report date bounds. The search term is client-escaped (`\\` → `\\\\`, `"` → `\"`), so the parser must unescape both inside quoted strings. | Real parser to AST to parameterised SQL. Field names whitelisted per collection. Implement `~` as case-insensitive LIKE with `%`/`_` escaped in the term. Reject anything else with 400. |
| `sort` | `field`, `-field` | Whitelisted columns |
| `expand` | Single (`shop`, `category`) and nested (`product,product.category`, `product,location`) | Relation metadata, max two levels |
| `fields`, `getList` paging, `getFullList` (SDK pages with perPage=1000 and skipTotal) | Yes | Implement `page`, `perPage`, `skipTotal`, `fields`; return PB envelope `{page, perPage, totalItems, totalPages, items}` (`totalItems`/`totalPages` = -1 when `skipTotal`). SDK 0.26.8 requests `perPage=1000` and advances only while `items.length === response.perPage`; if you cap the page size lower, echo the **actual** `perPage` in the envelope or lists above the cap silently truncate. |
| Collection rules (16 collections x 5 operations) | Yes, enforced at API level | Declarative rules table. Shapes: authenticated; role in set; the special predicates listed below |
| Hooks (4) | Yes | Reimplement in the write path (below) |
| Auth collection (`authWithPassword`, JWT) | Login only. No verify/reset/OAuth. No `/auth-refresh` needed: SDK 0.26.8 registers auto-refresh only for `_superusers`, not `users`; expiry forces re-login. | D3 |
| Users CRUD through the SDK (create with `password`/`passwordConfirm`, password change, delete) | Yes (admin and manager user pages) | Shim for `users` with hashing |
| `GET /api/custom/users` (email-hiding bypass) | Yes | Trivial: nothing is hidden. Must return `id, email, role, name, assigned_shop, verified, created` — the admin/manager users pages read `verified` (active) and `created` (date column). |
| File storage (multipart `FormData`, `logo = ""` removes) | `print_settings.logo` only | D4 |
| Realtime | No | Nothing |
| Admin UI `/_/` and superuser upsert in `entrypoint.sh` | Operationally | In-app `/admin` pages for users, logs and backups, plus admin seed/import scripts. There is no direct collection/index editor. |
| Self-healing schema bootstrap | Yes (`collections/schema.go`) | Numbered SQL migrations applied on DO start under `blockConcurrencyWhile`, tracked in a `_migrations` table |
| Static SPA hosting with fallback | Yes | Workers static assets with SPA fallback |
| TLS, process supervision, Docker/Koyeb | Yes | Cloudflare |

### Rules that are not plain "authenticated" or "role in set"
- `bills` list/view: `admin` or `manager`, otherwise only rows where `created_by = me`.
- `bills` create: `pos` users may only create for `shop = assigned_shop`.
- `stock` update: admin/manager only (stock_entry must use `/stock/adjust`).
- `bill_items` create: admin/manager/pos. `stock_movements` create: admin/manager/stock_entry.
- Everything else: copy from `collections/schema.go` mechanically. Generate the table from that file, do not retype it.

### Hooks to reimplement (from `backend/main.go`)
1. Product create: default `is_active = true` when the body omits it.
2. Product delete: if referenced by `stock`, `stock_movements`, `bill_items`, `bill_return_items` or `stock_transfer_items`, set `is_active = false` and keep the row (soft delete); otherwise hard delete.
3. Vendor delete: 400 `"Cannot delete a vendor that has purchase batches."` when referenced by `stock_batches`.
4. Location delete: 400 `"Cannot delete a location that has associated stock, bills, or transfers."` when referenced by stock, bills or transfers.

---

## 3. Data model

`backend/pb_schema.json` and `backend/collections/schema.go` are the source of truth for exact columns, types, enums and indexes. Generate `migrations/0001_init.sql` from them. Summary, so you know what to expect:

- 16 tables: `locations`, `users`, `categories`, `products`, `stock`, `vendors`, `stock_batches`, `stock_movements`, `bills`, `bill_items`, `bill_returns`, `bill_return_items`, `system_logs`, `stock_transfers`, `stock_transfer_items`, `print_settings`, plus `files` and `_migrations`.
- Indexes to keep: unique `products.sku`; partial unique `products.barcode WHERE barcode != ''`; unique `stock(product, location)`; unique `bills.bill_number`, `stock_transfers.transfer_number`, `stock_batches.batch_number`; the read indexes listed in `AGENTS.md`.
- Add `CHECK (quantity >= 0)` on `stock` as defence in depth. The importer must fail loudly if the source data violates it.
- JSON-in-text columns: `products.details`, `bills.items`, `stock_transfers.batch_ids` (array of ids).
- PocketBase quirks to be aware of: `created` only exists on collections that declare it; `Required` on a PocketBase number means non-zero (the Go code works around this in `UpdateStockThreshold`). Do not carry that quirk into SQL.
- Do **not** port the default-location seeding by name. `EnsureDefaultLocations` looks up `Central Warehouse` / `Main Shop` by exact name, so renaming either would make the next startup create a fresh empty one. In the new system seed only when `locations` is empty.

---

## 4. Routes to port (30)

Port in this order. Each handler's Go source is the spec; keep the `{ "message": ... }` error shape, the status codes (400 bad body, 403 role, 404 not found, 422 business-rule failure) and the error strings verbatim.

| Group | Routes | Transactional | Notes |
|---|---|---|---|
| Stock | `POST /stock/adjust`, `POST /stock/threshold`, `GET /stock/alerts`, `GET /stock/movements` | adjust | Guarded update `quantity + delta >= 0`; create the stock row on first positive delta. Errors: `adjustment would result in negative stock`, `cannot set negative stock for a new product`. |
| Vendors, batches | `GET/POST /vendors`, `PATCH/DELETE /vendors/{id}`, `POST /stock/batches/create`, `GET /stock/batches`, `GET /stock/batches/next-number`, `GET /stock/batches/{id}` | create | Batch label: explicit number, else `{Vendor} - {YYYY-MM-DD}` (with `-2`, `-3`), else `PUR-{YYYY-MM-DD}-{NNN}`. Reuses the stock-delta helper. |
| Billing | `POST /bills/create`, `POST /bills/delete/{id}`, `POST /bills/return` | all three | See "Billing semantics" below. This is the highest-risk code. |
| Transfers | `GET /transfers`, `GET /transfers/{id}`, `POST /transfers/create`, `/{id}/complete`, `/{id}/cancel`, `/{id}/delete` | create, complete, cancel, delete | Complete: guarded deduction at source, upsert at destination, two movements per item, status to completed. Delete only when the transfer has no items. |
| Locations | `GET /locations`, `POST /locations`, `PATCH /locations/{id}` | no | Creating a second warehouse returns 422 `only one warehouse is allowed`. Read `UpdateLocation` for any similar rule. |
| Stats | `GET /stats/dashboard` (optional `?shop_id=`) | no | Revenue net of refunds in the period the return happened. Raw SQL with `DATE('now')` and `strftime`, works unchanged on SQLite. Note: boundaries are UTC today (see follow-ups). |
| Barcode | `GET /barcode/{productId}`, `POST /barcode/generate` | no (retry loop on unique collision) | Next barcode is `MAX(CAST(barcode AS INTEGER)) + 1`, zero-padded to 10. If the product already has a barcode, generate returns it unchanged. PNG output per D5 (server-side encoder first, client-side fallback). |
| Users, logs | `GET /users`, `POST /logs`, `GET /logs` | no | System-log rows are written inside the same transaction as the operation they describe. |

### Billing semantics to preserve
- Validation: items non-empty; each item needs `product_id`; quantity finite and > 0; `unit_price` finite and >= 0; `discount_percent` in 0..100. Shop is `shop_id`, falling back to the user's `assigned_shop`, else 400.
- Totals: `subtotal = sum(qty * unit_price)`; line discount = line x `discount_percent`; tax is levied on the discounted amount; `discount = line discounts + global discount`; `grand_total = subtotal + tax - discount`, floored at 0.
- `bill_items.line_total` is the discounted pre-tax amount. `bills.items` stores the request items as JSON.
- Stock deduction is scoped to the bill's shop and guarded. Errors: `no stock record for "<name>" at this shop — add stock first`, `insufficient stock for "<name>" at this shop`. Any failure rolls back the whole bill.
- One `sale` movement per item (negative quantity, `reference` = bill number). Bill numbers are `INV-%04d` from `MAX+1`; transfer numbers `TRF-%04d`. Inside a single DO transaction there are no collisions, so the retry loops can go, but keep the unique indexes.
- Delete: restore stock (re-insert the row if it was removed), add an `adjustment` movement `Bill deleted — <number>`, delete bill items, delete the original `sale` movements by reference, delete the bill. **What happens when the bill has returns is an implicit PocketBase behavior. Record it in the contract suite (scenario list below) and match it.**
- Return: only `paid` bills; `pos` limited to their shop; each line capped by quantity already returned; refund scaled by `grand_total / gross-of-bill` (clamped 0..1) and rounded to 2 decimals per line; writes `return` movements, `bill_returns` and `bill_return_items`.

---

## 5. Phases, work packages and gates

Rough size (to set expectations, not a promise): domain port about 1.5 to 2k lines of TypeScript, shim about 800 to 1,200, importer about 300, tests about 1.5k. Most of the effort and risk sits in the tests and the shim, not in the handlers.

### Phase 0: Safety net (no production changes)

The repo has **zero automated tests** (`find backend -name '*_test.go'` returns nothing). The contract suite below is the safety net for the whole migration.

- **WP-0.1 Snapshot.** Copy the live SQLite DB (about 2 MB) off the VPS to a local, git-ignored path. Document the exact command and who runs it. The 2026-11-22 R2 backup is already extracted at `temp/testDB/` (git-ignored): `data.db` 1.9 MB, `auxiliary.db` 4.1 MB, both WAL files empty; `PRAGMA integrity_check` returns `ok`. Use it as the fixture until the final production backup replaces it.
- **WP-0.2 Local reference backend.** Build and run the existing Go backend against the snapshot copy on a throwaway port. Write a seed script that creates one user per role with known passwords for tests.

**Test snapshot facts (2026-11-22 audit).** 4 users (one per role); 2 locations; 22 categories; 266 products (257 active, 9 soft-deleted); 397 stock rows (sum 3511, none negative); 2 vendors; 2 batches; 2376 movements; 874 bills (grand total 457,295.41; last `INV-0874`); 1724 bill items; 51 returns (refunds 16,433.84); 61 return items; 15 completed transfers (last `TRF-0017`); 134 transfer items; 1 print_settings row (logo empty); 972 logs from 2026-08-17 to 2026-11-21. No duplicate SKU, barcode, or `(product, location)`; no invalid JSON; no movement missing a location; no bill missing a shop. Six tables have no `created` column (`locations`, `categories`, `stock`, `bill_items`, `stock_transfer_items`, `print_settings`) and only `users` has `updated` — the importer must not assume them; synthesize when the shim needs a value. All bills are `paid`, all transfers `completed`, payment methods only `cash`/`upi`, so pending/cancelled/partial states must be created by contract tests.
- **WP-0.3 Usage inventory.** Script that extracts every distinct `pb.collection(...)` call shape (method, collection, filter/sort/expand/fields options) from `frontend/src` into `docs/pb-usage-inventory.md`. This defines the exact scope of the shim. Anything not in the inventory is out of scope.
- **WP-0.4 Contract suite** (`worker/test/contract/`, vitest). Drives a base URL exactly as the frontend does: the `pocketbase` JS SDK for collection calls, plain fetch with the raw token for `/api/custom/*`. Run it against the Go backend first and save normalised golden results (ids, timestamps and tokens replaced by placeholders). Later the same suite targets the Worker. Scenarios, at minimum:
  - login for each role; wrong password; every role-denied route returning 403; `pos` blocked from another shop's bill create
  - product CRUD including the `is_active` default and soft delete vs hard delete; duplicate SKU and duplicate barcode errors
  - stock purchase and adjustment, negative guard, stock row auto-creation; threshold update at quantity 0
  - batch create with each label variant (explicit, vendor-date with collision, auto)
  - bill create with line discounts, global discount, tax; oversell attempt leaves no bill, no items, no movements; bill delete restores stock; **delete a bill that has returns**
  - partial return, repeated partial return, over-return rejected, return on a non-paid bill rejected
  - transfer create, complete (destination row missing and present), cancel, delete (empty vs non-empty), insufficient stock at source
  - dashboard stats with and without `shop_id`, with a return in the period
  - users: create, update, password change, delete; location and vendor delete guards
  - print_settings create and update, with and without logo, logo removal
  - one list query per entry in the usage inventory
- **Gate 0:** suite green against the Go backend, scenario list reviewed by the owner, inventory committed.

### Phase 1: Skeleton, schema, data import

- **WP-1.1 Project.** `worker/` directory: Hono app, `LedgerDO` class, `wrangler.jsonc` with the DO binding, SQLite migration for the class, static assets binding, TypeScript strict. Separate `staging` environment from day one. A Durable Object is created near where it is first requested, so make the first request to the staging and production objects from a machine in India (check the docs for explicit placement hints before relying on this).
- **WP-1.2 Migrations.** Generate `migrations/0001_init.sql` from `pb_schema.json`. Runner applies pending migrations on DO start and records them in `_migrations`.
- **WP-1.3 Importer.** Script reads the snapshot SQLite, converts types (booleans, JSON text, dates), keeps ids and `created`, and calls `LedgerDO.importSnapshot()` which loads everything in one transaction. It refuses to run on a non-empty database. It does not import PocketBase auth internals; users are created separately with fresh password hashes.
- **WP-1.4 Reconciliation report.** Compares source and target: row count per table, `sum(stock.quantity)`, `sum(bills.grand_total)`, `sum(bill_returns.refund_total)`, highest bill number, highest transfer number, count of `is_active = 0` products. Output as a table the owner can read.
- **Gate 1:** import of the real snapshot succeeds on staging, the reconciliation report shows all equal, re-importing into an empty DB is repeatable.

### Phase 2: Domain port (custom routes)

- **WP-2.x** One package per group in section 4, in the order given: `src/domain/stock.ts`, `batches.ts`, `billing.ts`, `transfers.ts`, `stats.ts`, `locations.ts`, `logs.ts`, `barcode.ts`. Pure functions over a synchronous SQL handle, called inside `transactionSync`. Business failures throw a typed error that maps to 422 with `{ message }` and rolls back.
- **WP-2.y Routes.** Hono routes with a `requireRole(...)` middleware equivalent to `middleware/roles.go`, calling the DO.
- **Gate 2:** the `/api/custom/*` part of the contract suite is green against `wrangler dev`. Plus a concurrency test: two parallel bills for the last unit of a product, exactly one succeeds and stock never goes below zero.

### Phase 3: PocketBase-compatible shim and auth

- **WP-3.1 Auth.** `POST /api/collections/users/auth-with-password` returns `{ token, record }`, with `record` carrying the full user record: `id`, `collectionId`, `collectionName`, `email`, `name`, `role`, `assigned_shop`, `verified`, `created`, `updated`. Token is a JWT with `exp`. Accept the token in `Authorization` both raw (what the frontend sends) and as `Bearer`. No `/auth-refresh` route is required for `users` (SDK 0.26.8 auto-refresh is gated to `_superusers`); expired tokens force re-login.
- **WP-3.2 Records API.** List, view, create, update, delete for every collection in the usage inventory, with the filter parser, sort, expand (max 2 levels), fields and pagination described in section 2. Filter and sort fields are whitelisted per collection; values are always bound parameters. Unknown field or operator returns 400 and is logged. Additional required behavior:
  - Every record (list, view, create, update) includes `id`, `collectionId`, `collectionName`, `created`, `updated` plus the custom fields. SDK 0.26.8's `pb.files.getURL()` returns `""` when both `collectionId` and `collectionName` are absent, which silently drops the print-settings logo (`print.ts:50`, `manager/print-settings/+page.svelte:104,166`).
  - Serialize booleans as JSON `true`/`false` and JSON-in-TEXT columns (`products.details`, `bills.items`, `stock_transfers.batch_ids`) as parsed objects/arrays. Returning SQLite `0`/`1` or a JSON string flips the frontend's `!== false` checks and breaks `Object.entries(details)`.
  - Nested expands use the PocketBase shape `expand.product.expand.category`; the UI reads `s.expand?.product?.expand?.category?.name`.
- **WP-3.3 Rules.** Declarative per-collection, per-operation table generated from `schema.go`, plus the special predicates in section 2. The rule check runs before any read or write.
- **WP-3.4 Hooks.** The four hooks from section 2, applied in the write path.
- **WP-3.5 Users.** Create and update with `password`/`passwordConfirm` (hash with PBKDF2), delete. Validation errors in PocketBase-like shape (`{ status, message, data }`) where the UI reads them.
- **WP-3.6 Files.** Multipart on `print_settings` create/update, `logo = ""` removes, `GET /api/files/...` serves it with the right content type. This route must work without an `Authorization` header because the settings preview uses `<img src>`; make the logo route public (recommended) or add `logo_base64` to the settings response. Do not require auth and leave the preview silently broken.
- **WP-3.7 Seed.** Admin bootstrap command that creates the initial accounts from a local, git-ignored file, so staff accounts can be created without PocketBase's superuser tooling.
- **Gate 3:** the **complete** contract suite is green against the Worker with the **unchanged** frontend build pointed at it, and the manual click-through below passes for each of the four roles on staging.

Manual click-through (per role): log in; the role's landing page loads; one write (bill / stock entry / transfer / user edit); one list with filters; logout; account switcher; print settings with logo upload.

### Phase 4: Hosting, assets, barcode, cron

- **WP-4.1 Static assets.** Serve `frontend/build` through the assets binding with SPA fallback (every unknown non-API path returns `index.html`). Build with `VITE_PB_URL=/`.
- **WP-4.2 Barcode PNG** per D5 and section 6: server-side encoder first, client-side PNG fallback. No SVG.
- **WP-4.3 Cron.** Nightly export to R2; daily prune of `system_logs` older than 90 days (this replaces the prune at startup).
- **WP-4.4 Secrets and config.** `JWT_SECRET` via `wrangler secret`; nothing sensitive in the repo. Workers Logs on.
- **WP-4.5 Deploy.** Owner decision 2026-11-26: **no GitHub–Cloudflare integration.** Deploy manually with a logged-in Wrangler after frontend check/build and Worker typecheck. `npm run deploy:staging` targets `plstaging.yzlabs.dev`; `npm run deploy` targets `mygarments.yzlabs.dev`.
- **WP-4.6 Device test.** Companion app (Android and Windows) pointed at the staging URL: login, create a bill, receipt print, label print, camera barcode scan over HTTPS. Desktop browser print fallbacks from the HTTPS origin: the companion HTTP path (`http://localhost:8765`) and QZ Tray's localhost WebSocket. The Flutter WebView path is unaffected (JS channel, no network). Chrome treats loopback as trustworthy; verify Safari/Firefox if any device uses them. If the current deployment is already HTTPS this is pre-existing, not a regression. Installed-PWA upgrade test: an already-installed PWA picks up the new build without a manual cache clear.
- **WP-4.7 Latency.** Measure p95 for login, product list and bill create from the outlet's network. Also run a large report or the nightly export concurrently with a bill create to measure head-of-line blocking on the single DO. Write the numbers into the PR.
- **Gate 4:** staging passes the contract suite over the network, the device test and the PWA upgrade test; measured latency is acceptable to the owner.

### Phase 5: Cutover (**completed 2026-11-27**)

**Outcome:** production imported, reconciled, provisioned, smoke-tested and live at `https://mygarments.yzlabs.dev`. The final snapshot is archived in `temp/snapshots/` and R2 `snapshots/final-2026-11-27/`. The steps below are the executed runbook.

**Owner decision 2026-11-22: no fallback host.** The VPS is not renewed and there is no 14-day rollback target. **Owner decision 2026-11-26: no VPS backup at all** — the final DB snapshot is the only source.

Preconditions: Gates 0–4 green; Workers Paid active; `mygarments.yzlabs.dev` live; the final DB snapshot is integrity-checked and stored in at least two independent locations; it has been imported into the empty **rehearsal** Worker (`pocketledger-rehearsal`) and the reconciliation report matches; a written list of every device that must be switched (each companion app install, each installed PWA, each bookmark); the owner and the client have agreed a window when the outlet is closed.

1. Announce the window. Tell staff the app has a new address and everyone will have to log in once.
2. Freeze PocketBase: stop the service (or block writes), then take the final DB snapshot, checksum it, store at least two copies (one offline), and upload one to R2. This is the only copy; do not delete the old disk until production is verified.
3. Import into **production** (fresh DO), create the staff accounts **with the source user ids** (`users-template.mjs` + `provision-users.mjs`), run the reconciliation report. Stop here if any line differs.
4. Run `SMOKE_ACCOUNTS_FILE=../temp/production-smoke.json PB_URL=https://mygarments.yzlabs.dev npm run test:smoke`. It is read-only. Do not create synthetic bills or stock entries in production; validate writes on rehearsal, then treat the first real sale as the write-path check. Print existing bills/products for device tests.
5. Switch the devices, one by one, using the device list: set the new URL in the companion app, re-open or re-install the PWA, log in, print one receipt and one label. Tick each device off. The old system is off and must never accept writes again.
6. **No VPS rollback.** Keep the final snapshot and every R2 export immutable. If rollback is unavoidable, restore the final snapshot into a scratch DO (or the production DO via PITR) and re-enter any post-cutover sales; the owner decides. Do not restart the old system after new writes exist.
7. Daily for the first week: check logs, check that the nightly export appeared in R2, spot-check totals against the outlet's own records.

### Phase 6: Decommission and cleanup

The VPS subscription ends immediately after cutover, so there is no 14-day window. The restore drill was completed from the post-password production export into a scratch DO before decommissioning.

- Confirm the VPS is off/expired and cannot accept writes.
- Remove Caddy, the DuckDNS update cron job and the old DuckDNS name once nothing points at them.
- Keep `backend/` and the `old-go-backend` branch as reference until no longer needed; remove the Go release workflow only when the archive is no longer maintained.
- Keep the final snapshot, production R2 exports, and the R2 final-snapshot copy.
- Schedule a monthly restore drill.
- Add the contract suite to CI only if a disposable fixture can be provided.

---

## 6. Frontend changes: none expected, barcode stays PNG

Owner decision: **no SVG.** Keep the endpoint returning `image/png`, because both existing consumers already handle a PNG blob and QZ Tray rendering is then not a gamble.

Preferred order:

1. **Server-side PNG** — a pure-TS Code128 encoder in the Worker (e.g. `bwip-js`). Keeps the HTTP contract identical and requires no frontend change. Verify in `wrangler dev` and on a deployed Worker: 300×80 output, `Content-Type: image/png`, render in the product edit modal preview and in the QZ / `window.open` fallback.
2. **Client-side PNG** — if the Worker encoder is impractical (bundle size, CPU, no canvas), add a small browser encoder (`JsBarcode` → canvas → `toDataURL('image/png')`) and update the two consumers:
   - `frontend/src/routes/stock/products/+page.svelte` (`loadBarcodeImage`)
   - `frontend/src/lib/print.ts` (`printBarcode` fallback)

   That is the one allowed frontend edit. Keep the endpoint for compatibility or remove it from the contract; the Flutter print path is unaffected either way.

The Flutter app builds TSPL natively and never calls this endpoint, so no device changes are involved.

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| PocketBase behaviors that are implicit and invisible in the Go code (relation integrity on delete, validation messages, required-number semantics, cascades) | The recorded contract suite from Phase 0; any discrepancy is a test failure, not a guess. |
| Shim scope creep (someone adds a new filter operator) | Usage inventory is the scope; unknown operators return 400; extend only with a recorded scenario. |
| Stale service worker serves the old build after cutover | WP-4.6 PWA upgrade test; the build is the same frontend, so only the origin changes. |
| Single Durable Object located far from the outlet | Measure in WP-4.7. Check the docs for placement hints and jurisdiction options. **VERIFY**; do not assume. |
| Runaway usage on the shared Cloudflare account (the owner's other projects share it) | Separate Worker and DO per project, usage notifications on, review the first monthly bill. |
| Data loss | PITR (30 days), nightly R2 export, monthly restore drill. Never a single copy. |
| The VPS renewal date arrives before the migration is done | The current invoice covers 6 months and the portal offers no shorter term. Pay it (the client agreed) or ask host.co.in support for a shorter term (Q2). Either way the invoice is already sunk cost: do not let it drive the cutover date. |
| A device is missed at cutover and keeps writing to the old system | Written device list (Phase 5), PocketBase stopped or read-only after the final export, and a check of the old system's logs for writes after the freeze. |
| Client data lives in the owner's Cloudflare account | One-page hosting terms with the client: price, what is included, backup frequency, export on request, handover if the arrangement ends. |

---

## 8. Follow-ups found during the review (do not fix during the port)

Write each into `docs/migration-followups.md` and discuss with the owner after cutover.

1. **Privilege escalation.** `users` create/update rules allow any `manager` to create admins or promote themselves, and the manager users page offers the Admin and Manager roles. Decide whether managers may only manage `pos` and `stock_entry` accounts.
2. **Cross-shop read exposure.** `stock`, `bill_items`, `bill_returns` and `bill_return_items` list rules are open to any authenticated user. Shop scoping is done only in the client, which contradicts the "never trust the client to scope data" convention in `AGENTS.md`.
3. **Payment method enum mismatch.** The UI schema allows `cash | upi`; the database allows `cash | card | upi | credit`. Probably intentional, but undocumented.
4. **Stats day boundaries are UTC.** For an Indian outlet (IST) bills between 00:00 and 05:30 local count toward the previous day.
5. **Default-location seeding by name** (section 3).
6. **Client-side aggregation.** Six screens fetch all bills and compute on the client (`stats/overview`, `stats/[shopId]`, `billing/history`, `manager/sales`, `manager/reports`, `manager/+page`). Fine at today's volume; move to server-side aggregates when the data grows.
7. **Typed API.** Replace the shim screen by screen if you ever want to drop PocketBase's dialect from the frontend.
8. `AGENTS.md` says 29 routes and 14 collections; the code has 30 routes and 16 collections (including `users`).
9. **Money is still `float64`/SQLite `REAL`.** Parity keeps it, but move to integer paise (or a decimal library) behind the same JSON numbers after cutover; round per line once and total from rounded lines.
10. **Single-DO head-of-line blocking.** All reads and writes serialize through `LedgerDO`; a large export or report stalls checkout. Measure in WP-4.7 and chunk long operations (or move reads to a read model) if it shows.
11. **`print_settings` has no uniqueness guard.** The frontend does `getList(1,1)` and silently takes the first row. Add a one-row constraint (or a singleton row id) before cutover.
12. **Timestamps use a space separator** (`YYYY-MM-DD HH:MM:SS.mmmZ`). It works in V8 today but is not valid ISO 8601; iOS/Safari parsing is the risk. Keep parity for the port; switch to `T` in a follow-up with a test on the target devices.

---

## 9. Platform facts, verified 2026-11-22 (re-check before relying on them)

- D1: the only transaction mechanism described is `db.batch()`; statements are prepared up front, so a later statement cannot use an earlier statement's result. https://developers.cloudflare.com/d1/worker-api/d1-database/
- D1 limits: 10 GB per database on Workers Paid (500 MB on Free); 1,000 queries per invocation on Paid; 2 MB max row; 100 bound parameters per query. https://developers.cloudflare.com/d1/platform/limits
- Durable Objects SQLite storage: `transactionSync(callback)` rolls back if the callback throws and must be synchronous; `exec()` cannot run `BEGIN`/`SAVEPOINT`; point-in-time recovery for 30 days. https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- Durable Objects pricing: SQLite-backed objects are available on the Free plan; Paid includes 1M requests, 400,000 GB-s, 25 billion rows read, 50 million rows written, and 5 GB-month storage per month. https://developers.cloudflare.com/durable-objects/platform/pricing
- Workers pricing: Paid plan is a $5/month minimum per account with 10 million requests and 30 million CPU-ms included; Free has a 10 ms CPU limit per invocation and 100,000 requests per day. https://developers.cloudflare.com/workers/platform/pricing/
- PBKDF2 on Workers: a third-party post reports 100,000 iterations as the maximum `crypto.subtle` accepts there. Confirm against the Workers Web Crypto docs (https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) before choosing the iteration count. Source of the claim: https://lord.technology/2024/02/21/hashing-passwords-on-cloudflare-workers.html
- Workers Custom Domains require an active Cloudflare zone that you own; a hostname on someone else's zone cannot be used. https://developers.cloudflare.com/workers/configuration/routing/custom-domains/
- DuckDNS's documented record types are A, AAAA and TXT. Its spec page does not mention CNAME or nameserver delegation. https://www.duckdns.org/spec.jsp
- Durable Objects: each object has a name or id, is created near where it is first requested, handles requests one at a time, loses in-memory state after going idle but keeps its stored data; SQLite-backed storage capacity was 1 GB per object when that page was written, rising to 10 GB at general availability. https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/
- PocketBase JS SDK 0.26.8 (`frontend/package.json`), verified from the published bundle: `getFullList` defaults to `perPage=1000` and advances only while `items.length === response.perPage`; `files.getURL()` returns `""` unless the record has `collectionId` or `collectionName`; `authWithPassword` registers auto-refresh only when `isSuperusers`, so regular `users` sessions are not auto-refreshed. https://cdn.jsdelivr.net/npm/pocketbase@0.26.8/dist/pocketbase.es.mjs
- Frontend filter inventory (2026-11-22): operators actually used are `=`, `!=`, `>`, `>=`, `<=`, `~`, `&&`. `~` appears in bill-history search; `>=`/`<=` in manager dashboard/report date bounds. Full list in `FRONTEND_BACKEND_API_CONTRACT.md` §4.
- Workers static assets: 20,000 files per Worker version on Free / 100,000 on Paid, 25 MiB per file, asset requests free and unlimited; `not_found_handling = "single-page-application"` plus `run_worker_first` for `/api/*`. https://developers.cloudflare.com/workers/platform/limits/ and https://developers.cloudflare.com/workers/static-assets/routing/worker-script/
- Durable Objects SQLite limits: 10 GB per object and 5 GB storage per account on Workers Paid (1 GB per object / 5 GB total on Free); 1,000 requests/s soft limit per object; PITR restores the whole database to a bookmark within 30 days. https://developers.cloudflare.com/durable-objects/platform/limits/ and https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/
- **Not verified, check before use:** Durable Object RPC method-call syntax for the compatibility date you pin, placement/location hints, whether the dashboard has a SQL console for SQLite-backed DOs, R2 free-tier numbers, the chosen server-side PNG encoder (e.g. `bwip-js`) running inside Workers.

---

## 10. Owner decisions needed before Phase 0 starts (not for agents)

- **Q1 (answered 2026-11-26: `yzlabs.dev` on Cloudflare).** Staging is `plstaging.yzlabs.dev`; production is `mygarments.yzlabs.dev`. Do not use a `workers.dev` production URL.
- **Q2 (answered 2026-11-22: the VPS will not be renewed; there is no 14-day fallback).** No VPS backup is being taken. The final DB snapshot must be taken before expiry and copied to two independent locations. Treat the remaining days as a data-safety window, not as a cutover deadline; the outlet is down after expiry until Gate 4 passes.
- **Q3.** Passwords for the staff accounts at cutover: who sets them and how do they reach staff?
- **Q4 (answered 2026-11-22: implement on the Durable Object first).** Evaluate Neon/Supabase only after WP-4.7 latency is measured on the real outlet network. Do not switch the database mid-port; the parity suite runs against the DO implementation first.
- **Q5.** Hosting terms for the client (price, backups, handover). Drafting them is a separate small task.
