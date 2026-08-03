---
title: Inventory
description: Manage stock levels, adjust quantities, and maintain the product catalogue.
---

The stock section (`/stock`) is accessible to `stock_entry`, `manager`, and `admin` roles.

## Inventory view

The main inventory page shows all products with their current quantities at every location. Columns:

| Column | Notes |
|---|---|
| Product | Name + SKU |
| Category | Product category |
| Location | Warehouse or shop |
| Quantity | Current stock level |
| Low stock threshold | Alert fires when quantity ≤ threshold |
| Actions | Adjust, view movements |

**Low-stock alerts** appear as a badge in the sidebar and a panel at the top of the page. Click **Alerts** to filter to only low-stock items.

Use the **Location filter** to view stock at a specific warehouse or shop.

## Adding stock in batches (vendor purchases)

Click **Add Stock** on the inventory page to open the batch popup — record a whole vendor delivery in one go, instead of one product at a time.

| Field | Notes |
|---|---|
| Stock Bill No. | Auto-filled: `PUR-YYYY-MM-DD-NNN` with no vendor, or `Vendor Name - YYYY-MM-DD` when a vendor is selected (a `-2`, `-3`… suffix is added for repeat deliveries from the same vendor on the same day). Type over it to use your own bill number — the auto-fill stops after a manual edit. |
| Vendor | Pick an existing vendor, or add one inline (name + phone). Manage/rename/delete vendors from the same popup. |
| Location | Which warehouse or shop receives the stock |
| Products | One row per product — search by name/SKU or scan a barcode, then enter the quantity. Add as many rows as needed. |
| Note | Optional note for the whole batch (visible in the batch detail) |

**Save Batch** writes one `stock_batches` header plus a `purchase` movement for every line, atomically — either the whole batch lands or nothing does. The batch shows up in the **Batches** view (inventory page), where you can click any batch to see its products and quantities. `sale` and `transfer_in/out` movements are written automatically by the billing and transfer handlers.

## Adjusting stock (single product)

Click **Adjust** on any stock row to open the adjust popup — used for corrections (shrinkage, damage, count discrepancy) or one-off purchases.

| Field | Notes |
|---|---|
| Product | Pre-filled if coming from a row action |
| Location | Which warehouse or shop |
| Type | `purchase` · `adjustment` |
| Quantity | Positive to add, negative to remove |
| Notes | Optional reason (visible in stock movements log) |

Every adjustment writes a `stock_movements` record atomically. The adjust endpoint (`POST /api/custom/stock/adjust`) is the only way to change stock quantities — direct PATCH on the stock collection is blocked for `stock_entry` by the collection access rules.

**Movement types:**
- `purchase` — stock received from a supplier (batch purchases are grouped under the batch label)
- `adjustment` — manual correction (shrinkage, damage, count discrepancy)

## Products

`/stock/products` — the product catalogue. Create, edit, and search products.

### Product fields

| Field | Notes |
|---|---|
| Name | Product display name |
| Category | Must exist in categories first |
| SKU | Auto-generated as `{CAT}-{NAME}-{NNNN}` — override at any time |
| Barcode | Auto-incremented 10-digit integer if left blank; or enter manually |
| Sale price | Default unit price for billing |
| Purchase price | Cost price (for reports) |
| Tax rate | Applied to sales |
| Details | Free-form key-value attributes (e.g. Color, Size) |

### SKU format

Auto-generated SKU: first 3 chars of category + first 3-5 chars of product name + zero-padded count.
Example: `ELE-SAM-0042` for the 42nd product in "Electronics" named "Samsung...".

Auto-fills as you type the product name. Set your own by typing in the SKU field (auto-generation is disabled after manual edit).

### Barcode generation

- **At create time** — leave barcode blank; the frontend queries the highest existing barcode and increments it
- **For existing products** — click **Generate Barcode** on the product row; the backend handler does the same MAX+1 logic
- **Print barcode** — click the barcode icon to print a 50×30 mm label with product name, price (optional), and SKU (optional)

## Categories

`/stock/categories` — manage product categories. Categories are referenced by products and by the SKU auto-generation logic.
