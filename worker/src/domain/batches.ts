import { applyStockDelta } from "./stock";
import { nextBatchNumber, resolveBatchNumber } from "./numbering";
import {
  all,
  fail,
  formatMoney,
  newId,
  one,
  text,
  writeLog,
  type CurrentUser,
  type SqlRow,
} from "./util";

export interface BatchSummary {
  id: string;
  batch_number: string;
  vendor: string;
  vendor_name: string;
  location: string;
  location_name: string;
  note: string;
  item_count: number;
  total_quantity: number;
  created: string;
}

export interface BatchDetail extends BatchSummary {
  items: {
    product_id: string;
    product_name: string;
    sku: string;
    quantity: number;
    created: string;
  }[];
}

interface BatchItem {
  product_id: string;
  quantity: number;
}

interface NameMaps {
  vendors: Map<string, string>;
  locations: Map<string, string>;
}

function nameMaps(sql: SqlStorage): NameMaps {
  return {
    vendors: new Map(
      all<{ id: string; name: string }>(sql, "SELECT id, name FROM vendors").map((v) => [v.id, v.name]),
    ),
    locations: new Map(
      all<{ id: string; name: string }>(sql, "SELECT id, name FROM locations").map((l) => [l.id, l.name]),
    ),
  };
}

function summary(row: SqlRow, maps: NameMaps): BatchSummary {
  const vendor = text(row.vendor);
  const location = text(row.location);
  return {
    id: text(row.id),
    batch_number: text(row.batch_number),
    vendor,
    vendor_name: maps.vendors.get(vendor) ?? "",
    location,
    location_name: maps.locations.get(location) ?? "",
    note: text(row.note),
    item_count: Number(row.item_count),
    total_quantity: Number(row.total_quantity),
    created: text(row.created),
  };
}

export function createBatch(
  sql: SqlStorage,
  input: Record<string, unknown>,
  user: CurrentUser,
): { batch_id: string; batch_number: string } {
  const locationId = text(input.location_id);
  const vendorId = text(input.vendor_id);
  const explicit = text(input.batch_number);
  const note = text(input.note);
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (!locationId) fail(400, "location_id is required");
  if (rawItems.length === 0) fail(400, "items cannot be empty");
  const seen = new Set<string>();
  const items: BatchItem[] = [];
  for (const raw of rawItems) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const productId = text(item.product_id);
    const quantity = Number(item.quantity);
    if (!productId) fail(400, "each item must have a product_id");
    if (!Number.isFinite(quantity) || quantity <= 0) fail(400, "all item quantities must be positive");
    if (seen.has(productId)) fail(400, "duplicate product in items");
    seen.add(productId);
    items.push({ product_id: productId, quantity });
  }

  let vendorName = "";
  if (vendorId) {
    const vendor = one<{ name: string }>(sql, "SELECT name FROM vendors WHERE id = ?", vendorId);
    if (!vendor) fail(400, "vendor not found");
    vendorName = vendor.name;
  }

  const batchNumber = resolveBatchNumber(sql, explicit, vendorName);
  if (one(sql, "SELECT id FROM stock_batches WHERE batch_number = ?", batchNumber)) {
    fail(422, "batch_number: Value must be unique.");
  }
  for (const item of items) {
    if (!one(sql, "SELECT id FROM products WHERE id = ?", item.product_id)) {
      fail(422, `product ${item.product_id} not found`);
    }
  }

  const batchId = newId();
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  sql.exec(
    `INSERT INTO stock_batches (id, batch_number, vendor, location, note, item_count, total_quantity)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    batchId,
    batchNumber,
    vendorId,
    locationId,
    note,
    items.length,
    total,
  );
  for (const item of items) {
    applyStockDelta(sql, item.product_id, locationId, item.quantity);
    sql.exec(
      `INSERT INTO stock_movements (id, product, location, type, quantity, batch, reference, note)
       VALUES (?, ?, ?, 'purchase', ?, ?, ?, ?)`,
      newId(),
      item.product_id,
      locationId,
      item.quantity,
      batchId,
      batchNumber,
      note,
    );
  }
  writeLog(sql, {
    message: `POST /api/custom/stock/batches/create — ${batchNumber}`,
    status_code: 201,
    details: `Location: ${locationId} | Vendor: ${vendorName} | Items: ${items.length} | Qty: ${formatMoney(total)}`,
    source: "stock",
    user_id: user.id,
  });
  return { batch_id: batchId, batch_number: batchNumber };
}

export function listBatches(
  sql: SqlStorage,
  filters: { vendor_id?: string; location_id?: string },
): BatchSummary[] {
  const where: string[] = [];
  const params: SqlStorageValue[] = [];
  if (filters.vendor_id) {
    where.push("vendor = ?");
    params.push(filters.vendor_id);
  }
  if (filters.location_id) {
    where.push("location = ?");
    params.push(filters.location_id);
  }
  const rows = all<SqlRow>(
    sql,
    `SELECT * FROM stock_batches ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created DESC`,
    ...params,
  );
  const maps = nameMaps(sql);
  return rows.map((row) => summary(row, maps));
}

export function batchDetail(sql: SqlStorage, id: string): BatchDetail {
  const batch = one<SqlRow>(sql, "SELECT * FROM stock_batches WHERE id = ?", id);
  if (!batch) fail(404, "batch not found");
  const movements = all<{
    product: string;
    quantity: number;
    created: string;
  }>(
    sql,
    "SELECT product, quantity, created FROM stock_movements WHERE batch = ? ORDER BY created DESC",
    id,
  );
  const products = new Map(
    all<{ id: string; name: string; sku: string }>(sql, "SELECT id, name, sku FROM products").map(
      (p) => [p.id, p],
    ),
  );
  const maps = nameMaps(sql);
  return {
    ...summary(batch, maps),
    items: movements.map((m) => ({
      product_id: m.product,
      product_name: products.get(m.product)?.name ?? "",
      sku: products.get(m.product)?.sku ?? "",
      quantity: Number(m.quantity),
      created: m.created,
    })),
  };
}

export function previewBatchNumber(sql: SqlStorage): { batch_number: string } {
  return { batch_number: nextBatchNumber(sql) };
}

