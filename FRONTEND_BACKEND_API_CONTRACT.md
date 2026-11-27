# Frontend → Backend API Contract

> **Current implementation:** `https://mygarments.yzlabs.dev` runs the Cloudflare
> Worker in `worker/`. The contract below is still the frontend contract; the Go
> handlers named here are archived on `old-go-backend`. Worker parity is covered
> by `worker/test/contract/`.

Every backend surface the SvelteKit frontend actually calls, with the JSON it requires.
Derived from `frontend/src/**` (call sites cited) and cross-checked against the archived Go handlers.

Two families:

1. **PocketBase built-ins** — `/api/collections/{name}/records`, auth, files.
2. **Custom routes** — `/api/custom/*` via `customFetch()` (`frontend/src/lib/pb.ts:16`).

---

## 1. Conventions

- **Base URL**: `PB_URL` (`pb.ts:10`) — `VITE_PB_URL` if set and not `/`, else `window.location.origin`.
- **Auth header**: `Authorization: <token>` (raw token, no `Bearer` prefix) — `pb.ts:21`. PocketBase itself sends the same shape.
- **Success bodies**: JSON. `204` is tolerated and mapped to `null` (`pb.ts:24`).
- **Error bodies**: `{ "message": "..." }`; the frontend surfaces `message` verbatim (`pb.ts:22-23`).
- **List envelope** (PocketBase `getList`):
  ```json
  { "page": 1, "perPage": 25, "totalItems": 0, "totalPages": 0, "items": [] }
  ```
  `getFullList` returns a bare `[...]` array. `getOne` returns a bare record object.
- **Record base fields**: `id`, `collectionId`, `collectionName`, `created`, `updated` (PocketBase adds these; the frontend only relies on `id`, `created`, and the custom fields below).
- **`expand`** returns joined records under `record.expand.<relationName>`.

---

## 2. PocketBase built-in endpoints

### 2.1 Auth

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/collections/users/auth-with-password` | `{"identity":"email","password":"..."}` | `{"token":"...","record":{...user}}` |

Called by `frontend/src/routes/+page.svelte:46` and `frontend/src/lib/components/AccountSwitcher.svelte:78`.

`record` fields required: `id`, `email`, `role`, `name`, `assigned_shop`, `verified`.

### 2.2 Files

| Method | Path | Notes |
|---|---|---|
| GET | `/api/files/{collectionId}/{recordId}/{filename}` (`pb.files.getUrl`) | Logo fetch: `print.ts:50`, `manager/print-settings/+page.svelte:104`. Needs `?thumb=0x100` support for the settings preview. Auth token sent as `Authorization` when fetching the base64 logo (`print.ts:52-54`). |

### 2.3 Collection REST

Endpoints used: `GET /records` (list / getFullList / getOne), `POST /records`, `PATCH /records/{id}`, `DELETE /records/{id}`.

Collections referenced: `locations`, `users`, `categories`, `products`, `stock`, `stock_movements`, `vendors`, `bills`, `bill_items`, `bill_returns`, `bill_return_items`, `print_settings`, `system_logs`.
(`stock_batches`, `stock_transfers`, `stock_transfer_items` are **not** read via the collection API — custom routes only.)

#### `locations`

Required read fields: `id`, `name`, `type`, `address`, `phone`, `is_active`.

| Query | Where |
|---|---|
| `getFullList({filter:"type = 'shop' && is_active = true", sort:"name"})` | billing, history, shops, stats, manager |
| `getFullList({filter:"type = 'shop'", sort:"name"})` | admin/manager users |
| `getFullList({filter:"type = 'warehouse' && is_active = true"})` | warehouse |
| `getFullList({sort:"name"})` | inventory, products, manager stock |
| `getFullList({filter:"is_active = true", sort:"name"})` | transfers |
| `getOne(id)` | billing, history, stats |

No writes via collection REST.

#### `users`

Required read fields: `id`, `email`, `role`, `name`, `assigned_shop`, `verified`, `created` (auth record + login).

Writes (`admin/users`, `manager/users`):

```json
// create
{
  "email": "a@b.c",
  "name": "Full Name",
  "role": "admin|manager|pos|stock_entry",
  "assigned_shop": "locationId|null",
  "password": "secret",
  "passwordConfirm": "secret"
}
// update (profile)
{ "email": "...", "name": "...", "role": "...", "assigned_shop": "locationId|null" }
// password change
{ "password": "newsecret", "passwordConfirm": "newsecret" }
```

Delete: `DELETE /records/{id}`.

#### `categories`

Required read fields: `id`, `name`, `description`.

- List: `getFullList({sort:"name"})` (`stock/products`).
- Create: `{"name":"...","description":"..."}` (products page inline + category form).

#### `products`

Required read fields: `id`, `name`, `sku`, `barcode`, `category`, `cost_price`, `selling_price`, `tax_rate`, `details` (object of string→string), `is_active`, `created`, `expand.category.name`.

| Query | Where |
|---|---|
| `getFullList({filter:"is_active = true", expand:"category", sort:"name"})` | inventory, transfers |
| `getFullList({filter:"is_active = true", expand:"category", sort:"-created"})` | products |
| `getFullList({filter:"is_active = true", sort:"name"})` | warehouse |
| `getFullList({filter:"is_active = true"})` | billing |
| `getList(1,1,{filter:"category = \"id\""})` / `{filter:"category = \"\""}` → `totalItems` used for SKU counter | products |
| `getList(1,1,{filter:"barcode != \"\"", sort:"-barcode"})` → last barcode | products |

Write payload:

```json
{
  "name": "Product",
  "sku": "CAT-NAM-0001",
  "barcode": "0000000042",
  "category": "categoryId",
  "selling_price": 499,
  "cost_price": 250,
  "tax_rate": 5,
  "details": { "Color": "Red", "Size": "XL" }
}
```

`create` → record (`id` used to create initial stock); `update`; `delete` (soft-delete semantics).

#### `stock`

Required read fields: `id`, `product`, `location`, `quantity`, `low_stock_threshold`.
Required expands: `product` → `id,name,sku,barcode,cost_price,selling_price,is_active` and, when requested, `product.category.name`; `location` → `name`.

| Query | Where |
|---|---|
| `getFullList({filter:"location = \"<id>\""})` | billing, shops |
| `getFullList({filter:"location = \"<id>\" && quantity > 0", fields:"id,product,quantity"})` | transfers |
| `getFullList({expand:"product,product.category"})` / `+ location` | manager, shops, warehouse, reports, inventory |
| `getFullList({fields:"product,location,quantity,low_stock_threshold"})` | products |
| `getFullList({filter:"product = \"<id>\" && location = \"<id>\""})` | products (threshold lookup after create) |

No collection writes (adjustments go through `/stock/adjust`, thresholds through `/stock/threshold`).

#### `stock_movements`

| Query | Where |
|---|---|
| `getFullList({filter:"product = \"<id>\" && type = \"sale\"", fields:"location,quantity"})` | products details modal |

Required fields: `location`, `quantity` (sales stored negative; the frontend takes `abs`).

#### `vendors`

Required read fields: `id`, `name`, `phone`, `address`, `note`, `created`.

- `getFullList({sort:"name"})` (`inventory`).
- Writes also exist via custom `/vendors` (below); both paths are live.

#### `bills`

Required read fields: `id`, `bill_number`, `shop`, `customer_name`, `customer_phone`, `notes`, `subtotal`, `tax_total`, `discount`, `grand_total`, `payment_method`, `payment_status`, `created`; `expand.shop.name`.

| Query | Where |
|---|---|
| `getFullList({filter:"shop = \"<id>\"", sort:"-created"})` / `getList(page,perPage,{filter,sort})` | stats/[shopId] |
| `getFullList({sort:"-created", expand:"shop"})` / `getList(...)` | stats/overview, history |
| `getFullList({filter:"shop = \"<id>\" && bill_number ~ \"<term>\"", sort:"-created", expand:"shop"})` | history search |
| `getFullList({filter:"payment_status = 'paid'", sort:"-created"})` | manager sales |
| `getFullList({filter:"payment_status = 'paid' && shop = \"<id>\" && created >= \"...\"", sort:"-created"})` | manager dashboard |
| `getFullList({filter:"created >= \"...\" && created <= \"...\"", sort:"-created", expand:"shop"})` | manager reports |
| `getOne(id,{expand:"shop"})` | BillDetailModal |

#### `bill_items`

Required read fields: `id`, `bill`, `product_name`, `quantity`, `unit_price`, `tax_rate`, `discount_percent`, `discount_amount`, `line_total`.

- `getFullList({filter:"bill = \"<id>\"", sort:"product_name"})` (history, bill detail).

#### `bill_returns`

Required read fields: `id`, `bill`, `shop`, `payment_method`, `refund_total`, `note`, `created`.

- `getFullList({filter:"bill = \"<id>\"", sort:"-created"})` (bill detail).

#### `bill_return_items`

Required read fields: `id`, `bill`, `bill_item`, `bill_return`, `product_name`, `quantity`, `unit_price`, `tax_rate`, `discount_percent`, `line_total`, `tax_amount`, `refund_amount`, `created`.

- `getFullList({filter:"bill = \"<id>\"", sort:"created"})` (history, ReturnModal, bill detail).

#### `print_settings`

Required read fields: `id`, `shop_name`, `shop_address`, `shop_phone`, `gst_number`, `receipt_footer`, `show_customer_info`, `show_tax_breakdown`, `barcode_show_sku`, `barcode_show_price`, `receipt_printer`, `label_printer`, `logo` (filename).

- `getList(1,1)` (`print.ts:65`, `manager/print-settings`).
- `update(id, payload)`, `create(payload)` — JSON or `FormData` when a logo file is attached; `logo: ""` removes it.

#### `system_logs`

Required read fields: `id`, `level`, `message`, `status_code`, `details`, `source`, `created`.

- `getList(1,200,{sort:"-created"})` (`admin/logs`).

---

## 3. Custom endpoints (`/api/custom/*`)

All require auth (`RequireAuth` + per-route role middleware). Error shape is always `{"message":"..."}`.

### 3.1 Billing

#### `POST /bills/create`
Roles: admin, manager, pos. Consumer: `routes/billing/+page.svelte:358`.

Request:
```json
{
  "shop_id": "locationId",
  "customer_name": "",
  "customer_phone": "",
  "items": [
    { "product_id": "p1", "quantity": 2, "unit_price": 499, "tax_rate": 5, "discount_percent": 0 }
  ],
  "discount": 0,
  "payment_method": "cash|upi",
  "payment_status": "paid|pending|partial",
  "notes": ""
}
```

Response `201`:
```json
{ "bill_id": "id", "bill_number": "INV-0007", "grand_total": 1047.9 }
```

Frontend requires `bill_number` and `grand_total` (receipt printing + UI). `bill_id` unused.

#### `POST /bills/return`
Roles: admin, manager, pos. Consumer: `billing/history/ReturnModal.svelte:153`.

Request:
```json
{
  "bill_id": "id",
  "note": "",
  "items": [ { "bill_item_id": "id", "quantity": 1 } ]
}
```

Response `201`:
```json
{ "return_id": "id", "bill_number": "INV-0007", "refund_total": 249.5 }
```

Frontend requires `refund_total`, `bill_number`.

#### `POST /bills/delete/{id}`
Roles: admin, manager. Consumer: `BillDetailModal.svelte:151`.

No request body. Success body not read (`{"status":"deleted"}` is fine). Errors must carry `message`.

### 3.2 Locations

#### `POST /locations`
Roles: admin, manager. Consumer: `stats/overview/+page.svelte:204` (create shop).

Request:
```json
{ "name": "Shop A", "type": "shop", "address": "...", "phone": "..." }
```

Response body not read. `201` on success; `422 {"message":"only one warehouse is allowed"}` must stay if the rule is kept.

(`GET /locations`, `PATCH /locations/{id}` exist in the backend but the frontend does not call them.)

### 3.3 Users

#### `GET /users`
Roles: admin, manager. Consumers: `admin/users`, `manager/users`.

Response: bare array.
```json
[
  {
    "id": "id",
    "email": "a@b.c",
    "role": "admin|manager|pos|stock_entry",
    "name": "Full Name",
    "assigned_shop": "locationId or empty",
    "verified": true,
    "created": "2026-01-01 10:00:00.000Z",
    "lastResetSent": ""
  }
]
```

Frontend requires: `id`, `email`, `role`, `name`, `assigned_shop`, `verified` (mapped to “active”), `created` (date part only).

### 3.4 Stats

#### `GET /stats/dashboard` (optional `?shop_id=`)
Roles: all authenticated. Consumers: manager dashboard, manager sales, stats overview, stats/[shopId].

Response:
```json
{
  "today_revenue": 1234.5,
  "week_revenue": 5000,
  "month_revenue": 20000,
  "top_products": [
    { "product_id": "id", "product_name": "Shirt", "total_qty": 12, "total_rev": 6000 }
  ],
  "payment_methods": [
    { "method": "cash", "total": 4000, "count": 10 }
  ]
}
```

All five fields are used; `top_products` and `payment_methods` may be empty arrays but not missing (the UI defaults with `|| []`, so missing is tolerated). Revenue is net of refunds.

### 3.5 Stock

#### `GET /stock/alerts?location_id={id}`
Roles: admin, manager, stock_entry. Consumers: `stock/shops`, `stats/[shopId]`.

Response: bare array.
```json
[
  { "product_id": "id", "product_name": "Shirt", "quantity": 2, "low_stock_threshold": 5 }
]
```

Frontend renders `product_name`, `quantity`, `low_stock_threshold`; `product_id` carried for lookups.

#### `POST /stock/adjust`
Roles: admin, manager, stock_entry. Consumers: warehouse, shops, inventory, products (initial stock).

Request:
```json
{
  "product_id": "id",
  "location_id": "id",
  "quantity": 10,
  "type": "purchase|adjustment",
  "note": "text"
}
```

`quantity` is signed (negative removes). Response body unused; errors must be `{"message":"..."}` (e.g. negative-stock rejection shown in the UI).

#### `POST /stock/threshold`
Roles: admin, manager, stock_entry. Consumers: inventory, shops, warehouse, products.

Request:
```json
{ "stock_id": "id", "low_stock_threshold": 5 }
```

Response body unused.

#### `GET /stock/movements?product_id={id}`
Roles: admin, manager, stock_entry. Consumer: `stock/inventory`.

Response: bare array.
```json
[
  {
    "id": "id",
    "type": "purchase|sale|adjustment|transfer_in|transfer_out|return",
    "quantity": -2,
    "location": "locationId",
    "location_name": "Shop A",
    "reference": "INV-0007",
    "note": "",
    "created": "2026-01-01 10:00:00.000Z"
  }
]
```

Frontend uses `location_name` (falls back to `location`), `reference`, `note`, `created`, `type`, `quantity`.

#### `GET /stock/batches` (optional `?vendor_id=&location_id=`)
Roles: admin, manager, stock_entry. Consumers: inventory, transfers.

Response: bare array.
```json
[
  {
    "id": "id",
    "batch_number": "Vendor - 2026-01-01",
    "vendor": "vendorId",
    "vendor_name": "Vendor",
    "location": "locationId",
    "location_name": "Warehouse",
    "note": "",
    "item_count": 3,
    "total_quantity": 25,
    "created": "2026-01-01 10:00:00.000Z"
  }
]
```

#### `GET /stock/batches/next-number`
Roles: admin, manager, stock_entry. Consumer: inventory batch modal.

Response:
```json
{ "batch_number": "PUR-2026-01-01-001" }
```

#### `POST /stock/batches/create`
Roles: admin, manager, stock_entry. Consumer: inventory.

Request:
```json
{
  "location_id": "id",
  "vendor_id": "id or empty",
  "batch_number": "optional override",
  "note": "",
  "items": [ { "product_id": "id", "quantity": 5 } ]
}
```

Response `201`: `{ "batch_id": "id", "batch_number": "..." }` — body unused.

#### `GET /stock/batches/{id}`
Roles: admin, manager, stock_entry. Consumers: inventory detail, transfers (rebuild from batch).

Response:
```json
{
  "id": "id",
  "batch_number": "PUR-2026-01-01-001",
  "vendor": "vendorId",
  "vendor_name": "Vendor",
  "location": "locationId",
  "location_name": "Warehouse",
  "note": "",
  "item_count": 2,
  "total_quantity": 10,
  "created": "2026-01-01 10:00:00.000Z",
  "items": [
    { "product_id": "id", "product_name": "Shirt", "sku": "SHI-...", "quantity": 5, "created": "..." }
  ]
}
```

Transfers needs `items[].product_id`, `items[].product_name`, `items[].quantity`.

### 3.6 Vendors

Consumers: `stock/inventory` (inline vendor management). `GET` list is also read via collection REST; keep both consistent.

`GET /vendors` → bare array; record shape:
```json
{ "id": "id", "name": "Vendor", "phone": "", "address": "", "note": "", "created": "..." }
```

`POST /vendors` request:
```json
{ "name": "Vendor", "phone": "", "address": "", "note": "" }
```
Response `201`: vendor record. **The created record is appended to the UI list and its `id` is selected**, so the response must include at least `id` + the read fields.

`PATCH /vendors/{id}` — same body; response replaces the row (`id`, `name`, `phone`, `address`, `note`, `created`).

`DELETE /vendors/{id}` — response unused; `422 {"message":"..."}` blocks deletion when batches reference the vendor.

### 3.7 Transfers

#### `GET /transfers` (optional `?status=pending|completed|cancelled`)
Roles: admin, manager, stock_entry. Consumer: `stock/transfers`.

Response: bare array.
```json
[
  {
    "id": "id",
    "transfer_number": "TRF-0007",
    "from_location": "locationId",
    "from_location_name": "Warehouse",
    "to_location": "locationId",
    "to_location_name": "Shop A",
    "status": "pending|completed|cancelled",
    "notes": "",
    "batch_ids": ["id"],
    "batch_numbers": ["PUR-..."],
    "item_count": 3,
    "created_by": "userId",
    "created": "2026-01-01 10:00:00.000Z"
  }
]
```

Frontend uses every field except `created_by` for display; `item_count` drives the delete affordance, names drive columns.

#### `GET /transfers/{id}`
Roles: admin, manager, stock_entry. Consumer: transfers detail modal + A4 PDF.

Response:
```json
{
  "id": "id",
  "transfer_number": "TRF-0007",
  "from_location": "locationId",
  "from_location_name": "Warehouse",
  "to_location": "locationId",
  "to_location_name": "Shop A",
  "status": "pending",
  "notes": "",
  "batch_ids": ["id"],
  "batch_numbers": ["PUR-..."],
  "created_by": "userId",
  "created": "2026-01-01 10:00:00.000Z",
  "items": [
    {
      "product_id": "id",
      "product_name": "Shirt",
      "sku": "SHI-...",
      "selling_price": 499,
      "quantity": 5,
      "note": ""
    }
  ]
}
```

#### `POST /transfers/create`
Roles: admin, manager, stock_entry. Request:
```json
{
  "from_location": "id",
  "to_location": "id",
  "notes": "",
  "batch_ids": ["id"],
  "items": [ { "product_id": "id", "quantity": 2, "note": "" } ]
}
```

The frontend also sends extra fields in each item (`productSearch`, `billQty`) — the backend must tolerate unknown JSON keys. Response `201` body unused.

#### `POST /transfers/{id}/complete`, `POST /transfers/{id}/cancel`, `POST /transfers/{id}/delete`
No request body. Response body unused; errors (`422`) must carry `message`.

### 3.8 Barcode

#### `GET /barcode/{productId}`
Roles: all authenticated. Consumers: `print.ts:877`, `stock/products/+page.svelte:119`.

Response: `image/png` (Code128, 300×80). Not JSON. Auth header required.

(`POST /barcode/generate` and `GET /logs`/`POST /logs` are implemented server-side but **not called by the frontend**.)

---

## 4. Query-feature matrix (must survive a rewrite)

A non-PocketBase backend must support, or the frontend must be rewritten:

**Filters used**
```
is_active = true
type = 'shop'
type = 'shop' && is_active = true
type = 'warehouse' && is_active = true
location = "<id>"
location = "<id>" && quantity > 0
product = "<id>"
product = "<id>" && location = "<id>"
product = "<id>" && type = "sale"
category = "<id>"
category = ""
barcode != ""
bill = "<id>"
shop = "<id>"
shop = "<id>" && bill_number ~ "<term>"
payment_status = 'paid'
payment_status = 'paid' && shop = "<id>" && created >= "<datetime>"
created >= "<datetime>"
created >= "<datetime>" && created <= "<datetime>"
```

**Sorts used**
```
-created, created, name, -barcode, product_name, location
```

**Expands used**
```
category
shop
product
product.category
product,location
product,product.category
product,product.category,location
```

**Sparse fields used**
```
id,product,quantity
product,location,quantity,low_stock_threshold
location,quantity
```

**Paging**
- `getList(page, perPage, {...})` for bills and system logs.
- `getFullList({...})` everywhere else (no paging params).
- `totalItems` used by the SKU counter and `totalPages` by bill pagination.

---

## 5. Frontend-facing print contract (not backend, listed to disambiguate)

`print.ts` also calls the companion app, never the backend:

| Method | URL | Payload |
|---|---|---|
| GET | `http://localhost:8765/status` | — |
| POST | `http://localhost:8765/print/barcode` | `{name, sku, barcode, selling_price, details, show_sku, show_price, shop_name, copies, logo_base64}` |
| POST | `http://localhost:8765/print/receipt` | `{bill_number, logo_base64, shop_name, shop_address, shop_phone, gst_number, receipt_footer, show_customer_info, show_tax_breakdown, date, items, subtotal, tax_total, discount, grand_total, payment_method, customer_name, customer_phone}` |

A backend rewrite that preserves sections 2–4 leaves the companion app untouched.
