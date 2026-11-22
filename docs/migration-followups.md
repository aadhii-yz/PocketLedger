# Migration follow-ups

Found while porting. **Do not fix during the parity port** — each item changes
behavior or the frontend. Discuss with the owner after cutover.

1. **Privilege escalation.** `users` create/update rules allow any `manager` to create admins or promote themselves, and the manager users page offers the Admin and Manager roles. Decide whether managers may only manage `pos` and `stock_entry` accounts. The contract suite records the current behavior deliberately.
2. **Cross-shop read exposure.** `stock`, `bill_items`, `bill_returns` and `bill_return_items` list rules are open to any authenticated user. Shop scoping happens only in the client, contradicting the “never trust the client to scope data” convention in `AGENTS.md`.
3. **`POST /api/custom/bills/create` does not scope `pos` users to their assigned shop.** The collection `createRule` enforces `shop = assigned_shop`, but the custom route accepts any `shop_id` and deducts that shop's stock. The frontend only offers the assigned shop, so this is not reachable from the UI; the contract suite records the handler behavior.
4. **Payment method enum mismatch.** The UI schema allows `cash | upi`; the database allows `cash | card | upi | credit`. Probably intentional, but undocumented.
5. **Stats day boundaries are UTC.** For an Indian outlet (IST), bills between 00:00 and 05:30 local count toward the previous day. Batch labels, by contrast, use server-local time.
6. **Default-location seeding by name.** `EnsureDefaultLocations` matches `Central Warehouse` / `Main Shop` by exact name, so renaming either creates a fresh empty location on the next startup. The new system seeds only when `locations` is empty.
7. **Client-side aggregation.** Six screens fetch all bills and compute on the client (`stats/overview`, `stats/[shopId]`, `billing/history`, `manager/sales`, `manager/reports`, `manager/+page`). Fine at today's volume; move to server-side aggregates when the data grows.
8. **Typed API.** Replace the shim screen by screen if the PocketBase dialect can be dropped from the frontend later.
9. **`AGENTS.md` route/collection counts.** It says 29 routes and 14 collections; the Go code registers 30 routes and 16 collections (including `users`).
10. **Money is still `float64`/SQLite `REAL`.** Parity keeps it, but move to integer paise (or a decimal library) behind the same JSON numbers after cutover; round per line once and total from rounded lines.
11. **Single-DO head-of-line blocking.** All reads and writes serialize through `LedgerDO`; a large export or report stalls checkout. Measure in WP-4.7 and chunk long operations (or move reads to a read model) if it shows.
12. **`print_settings` has no uniqueness guard.** The frontend does `getList(1, 1)` and silently takes the first row. Add a one-row constraint (or a singleton row id) before cutover.
13. **Timestamps use a space separator** (`YYYY-MM-DD HH:MM:SS.mmmZ`). It works in V8 today but is not valid ISO 8601; iOS/Safari parsing is the risk. Keep parity for the port; switch to `T` in a follow-up with a test on the target devices.
14. **Deleting a bill that has returns double-restores stock.** `DeleteBill` restores the full sold quantity for every line even when units were already returned, then removes the bill and its items while leaving `bill_returns` / `bill_return_items` orphaned. The contract suite pins this behavior; fixing it needs a product decision on returned bills.
15. **Admin import/bootstrap surface.** `POST /api/admin/import/*`, `/seed-users` and the gate-only fixture routes (`/api/admin/products`, `/stock`, `/bills/:id`, `/transfers/:id/items`) stay reachable in production behind `IMPORT_TOKEN`. Remove the secret or gate the routes to staging after cutover.
16. **`frontend` migrated to SvelteKit 3 / Zod 4 for the CVE audit.** `svelte.config.js` was removed (SvelteKit 3 reads config from the `sveltekit()` plugin in `vite.config.ts`), `$app/stores` moved to `$app/state`, and `invalid_type_error`/`error.errors` became `error`/`error.issues`. `$lib` is still configured through the deprecated `alias` option; migrate to subpath imports when convenient.
