import {
  all,
  changes,
  fail,
  formatMoney,
  newId,
  one,
  text,
  writeLog,
  type CurrentUser,
} from "./util";

export interface LowStockItem {
  product_id: string;
  product_name: string;
  quantity: number;
  low_stock_threshold: number;
}

export interface StockMovementView {
  id: string;
  type: string;
  quantity: number;
  location: string;
  location_name: string;
  reference: string;
  note: string;
  created: string;
}

/** Atomic guarded delta; creates the row on the first positive delta. */
export function applyStockDelta(
  sql: SqlStorage,
  productId: string,
  locationId: string,
  delta: number,
): void {
  sql.exec(
    `UPDATE stock SET quantity = quantity + ?
     WHERE product = ? AND location = ? AND quantity + ? >= 0`,
    delta,
    productId,
    locationId,
    delta,
  );
  if (changes(sql) > 0) return;
  const existing = one<{ c: number }>(
    sql,
    "SELECT COUNT(*) AS c FROM stock WHERE product = ? AND location = ?",
    productId,
    locationId,
  );
  if (Number(existing?.c ?? 0) > 0) fail(422, "adjustment would result in negative stock");
  if (delta < 0) fail(422, "cannot set negative stock for a new product");
  sql.exec(
    "INSERT INTO stock (id, product, location, quantity) VALUES (?, ?, ?, ?)",
    newId(),
    productId,
    locationId,
    delta,
  );
}

export function adjustStock(sql: SqlStorage, input: Record<string, unknown>, user: CurrentUser): { status: "ok" } {
  const productId = text(input.product_id);
  const locationId = text(input.location_id);
  const quantity = Number(input.quantity);
  const type = text(input.type);
  const note = text(input.note);
  if (!productId) fail(400, "product_id is required");
  if (!locationId) fail(400, "location_id is required");
  if (type !== "purchase" && type !== "adjustment") {
    fail(400, "type must be one of: purchase, adjustment");
  }
  if (!Number.isFinite(quantity) || quantity === 0) fail(400, "quantity must be a non-zero number");
  if (type === "purchase" && quantity < 0) fail(400, "purchase quantity must be positive");

  applyStockDelta(sql, productId, locationId, quantity);
  sql.exec(
    `INSERT INTO stock_movements (id, product, location, type, quantity, note)
     VALUES (?, ?, ?, ?, ?, ?)`,
    newId(),
    productId,
    locationId,
    type,
    quantity,
    note,
  );
  writeLog(sql, {
    level: "INFO",
    message: `POST /api/custom/stock/adjust — ${type} | product: ${productId}`,
    status_code: 200,
    details: `Location: ${locationId} | Quantity: ${formatMoney(quantity)} | Note: ${note}`,
    source: "stock",
    user_id: user.id,
  });
  return { status: "ok" };
}

export function updateThreshold(
  sql: SqlStorage,
  input: Record<string, unknown>,
): { status: "ok" } {
  const stockId = text(input.stock_id);
  const threshold = Number(input.low_stock_threshold);
  if (!stockId) fail(400, "stock_id is required");
  if (!Number.isFinite(threshold) || threshold < 0) fail(400, "threshold must be non-negative");
  const stock = one<{ id: string }>(sql, "SELECT id FROM stock WHERE id = ?", stockId);
  if (!stock) fail(404, "stock record not found");
  sql.exec("UPDATE stock SET low_stock_threshold = ? WHERE id = ?", threshold, stockId);
  return { status: "ok" };
}

export function getLowStock(sql: SqlStorage, locationId: string): LowStockItem[] {
  const params: SqlStorageValue[] = [];
  let filter = "";
  if (locationId) {
    filter = "AND s.location = ?";
    params.push(locationId);
  }
  return all<{
    product_id: string;
    product_name: string;
    quantity: number;
    low_stock_threshold: number;
  }>(
    sql,
    `SELECT s.product AS product_id, p.name AS product_name, s.quantity, s.low_stock_threshold
     FROM stock s JOIN products p ON p.id = s.product
     WHERE s.low_stock_threshold > 0 AND s.quantity <= s.low_stock_threshold AND p.is_active = 1
     ${filter}
     ORDER BY (s.quantity - s.low_stock_threshold) ASC`,
    ...params,
  );
}

export function stockMovements(sql: SqlStorage, productId: string): StockMovementView[] {
  if (!productId) fail(400, "product_id is required");
  const rows = all<{
    id: string;
    type: string;
    quantity: number;
    location: string;
    reference: string;
    note: string;
    created: string;
  }>(
    sql,
    `SELECT id, type, quantity, location, reference, note, created
     FROM stock_movements WHERE product = ? ORDER BY created DESC`,
    productId,
  );
  const locations = new Map(
    all<{ id: string; name: string }>(sql, "SELECT id, name FROM locations").map((l) => [l.id, l.name]),
  );
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    quantity: Number(r.quantity),
    location: r.location,
    location_name: locations.get(r.location) ?? "",
    reference: r.reference,
    note: r.note,
    created: r.created,
  }));
}

export function stockAlerts(sql: SqlStorage, locationId: string): LowStockItem[] {
  return getLowStock(sql, locationId);
}

