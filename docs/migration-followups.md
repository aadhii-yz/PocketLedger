# Migration follow-ups

Found while porting. The migration is **complete**; production runs the Worker
at `https://mygarments.yzlabs.dev`. These are post-cutover product/security
decisions, not parity work. The old Go implementation is archived on
`old-go-backend`.

1. **Privilege escalation.** `users` create/update rules allow any `manager` to create admins or promote themselves, and the manager users page offers the Admin and Manager roles. Decide whether managers may only manage `pos` and `stock_entry` accounts. The contract suite records the current behavior deliberately.
2. **Cross-shop read exposure.** `stock`, `bill_items`, `bill_returns` and `bill_return_items` list rules are open to any authenticated user. Shop scoping happens only in the client, contradicting the “never trust the client to scope data” convention in `AGENTS.md`.
3. **`POST /api/custom/bills/create` does not scope `pos` users to their assigned shop.** The collection `createRule` enforces `shop = assigned_shop`, but the custom route accepts any `shop_id` and deducts that shop's stock. The frontend only offers the assigned shop, so this is not reachable from the UI; the contract suite records the handler behavior.
4. **Payment method enum mismatch.** The UI schema allows `cash | upi`; the database allows `cash | card | upi | credit`. Probably intentional, but undocumented.
5. **Stats day boundaries are UTC.** For an Indian outlet (IST), bills between 00:00 and 05:30 local count toward the previous day. Batch labels, by contrast, use server-local time.
6. **Default-location seeding by name.** The old Go `EnsureDefaultLocations` matched `Central Warehouse` / `Main Shop` by exact name, so renaming either created a fresh empty location on the next startup. The Worker does not seed locations at startup; a fresh instance must create them or receive an import.
7. **Client-side aggregation.** Six screens fetch all bills and compute on the client (`stats/overview`, `stats/[shopId]`, `billing/history`, `manager/sales`, `manager/reports`, `manager/+page`). Fine at today's volume; move to server-side aggregates when the data grows.
8. **Typed API.** Replace the shim screen by screen if the PocketBase dialect can be dropped from the frontend later.
9. **`AGENTS.md` route/collection counts.** Resolved: the docs now state 30 routes and 16 tables.
10. **Money is still `float64`/SQLite `REAL`.** Parity keeps it; move to integer paise (or a decimal library) behind the same JSON numbers as post-cutover hardening. Round per line once and total from rounded lines.
11. **Single-DO head-of-line blocking.** All reads and writes serialize through `LedgerDO`; a large export or report stalls checkout. Measure in WP-4.7 and chunk long operations (or move reads to a read model) if it shows.
12. **`print_settings` has no uniqueness guard.** The frontend does `getList(1, 1)` and silently takes the first row. This remains a post-cutover hardening item: add a one-row constraint or singleton row id.
13. **Timestamps use a space separator** (`YYYY-MM-DD HH:MM:SS.mmmZ`). It works in V8 today but is not valid ISO 8601; iOS/Safari parsing is the risk. Keep parity for the port; switch to `T` in a follow-up with a test on the target devices.
14. **Deleting a bill that has returns fails and rolls back.** `DeleteBill` restores stock first, then PocketBase rejects deleting a `bill_item` that a `bill_return_item` references; the transaction rolls back and the bill stays intact. The store cannot delete a returned bill. Fixing this needs a product decision on deleting returns or cascading them.
15. **Admin import/bootstrap surface.** `POST /api/admin/import/*`, `/seed-users` and the gate-only fixture routes (`/api/admin/products`, `/stock`, `/bills/:id`, `/transfers/:id/items`) remain reachable in production behind `IMPORT_TOKEN`. Remove the secret or gate the routes to staging as post-cutover hardening.
16. **`frontend` migrated to SvelteKit 3 / Zod 4 for the CVE audit.** `svelte.config.js` was removed (SvelteKit 3 reads config from the `sveltekit()` plugin in `vite.config.ts`), `$app/stores` moved to `$app/state`, and `invalid_type_error`/`error.errors` became `error`/`error.issues`. `$lib` is still configured through the deprecated `alias` option; migrate to subpath imports when convenient.
17. **Product image uploads are not ported.** The records API accepts JSON fields, but only `print_settings.logo` reads multipart files; `products.image` stays a filename string. The current UI does not upload product images. Add it before exposing that control.
18. **`?thumb` is ignored for logos.** `GET /api/files/...?thumb=0x100` serves the original bytes with the original content type. The settings preview works, but it downloads the full logo; add Workers image transforms or a server-side resize if needed.
19. **Filter dialect is intentionally a subset.** The shim implements `= != > >= < <= ~ !~`, `&&`, `||`, parentheses, quoted literals and system fields. PocketBase's back-relation paths, geo/date macros and `?=` are not implemented; the frontend usage inventory never emits them.
