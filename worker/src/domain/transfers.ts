import { nextTransferNumber } from "./numbering";
import {
  all,
  changes,
  fail,
  newId,
  one,
  text,
  writeLog,
  type SqlRow,
  type CurrentUser,
} from "./util";

interface TransferItemInput {
  product_id: string;
  quantity: number;
  note: string;
}

export interface TransferSummary {
  id: string;
  transfer_number: string;
  from_location: string;
  from_location_name: string;
  to_location: string;
  to_location_name: string;
  status: string;
  notes: string;
  batch_ids: string[];
  batch_numbers: string[];
  item_count: number;
  created_by: string;
  created: string;
}

export interface TransferDetail extends Omit<TransferSummary, "item_count"> {
  items: {
    product_id: string;
    product_name: string;
    sku: string;
    selling_price: number;
    quantity: number;
    note: string;
  }[];
}

interface TransferMaps {
  locations: Map<string, string>;
  batches: Map<string, string>;
}

function maps(sql: SqlStorage): TransferMaps {
  return {
    locations: new Map(
      all<{ id: string; name: string }>(sql, "SELECT id, name FROM locations").map((l) => [l.id, l.name]),
    ),
    batches: new Map(
      all<{ id: string; batch_number: string }>(sql, "SELECT id, batch_number FROM stock_batches").map(
        (b) => [b.id, b.batch_number],
      ),
    ),
  };
}

function batchIds(row: SqlRow): string[] {
  try {
    const parsed: unknown = JSON.parse(text(row.batch_ids) || "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function summary(
  row: SqlRow,
  names: TransferMaps,
  itemCounts: Map<string, number>,
): TransferSummary {
  const from = text(row.from_location);
  const to = text(row.to_location);
  const ids = batchIds(row);
  return {
    id: text(row.id),
    transfer_number: text(row.transfer_number),
    from_location: from,
    from_location_name: names.locations.get(from) ?? "",
    to_location: to,
    to_location_name: names.locations.get(to) ?? "",
    status: text(row.status),
    notes: text(row.notes),
    batch_ids: ids,
    batch_numbers: ids.map((id) => names.batches.get(id) ?? "").filter(Boolean),
    item_count: itemCounts.get(text(row.id)) ?? 0,
    created_by: text(row.created_by),
    created: text(row.created),
  };
}

function itemCounts(sql: SqlStorage): Map<string, number> {
  return new Map(
    all<{ transfer: string; count: number }>(
      sql,
      "SELECT transfer, COUNT(*) AS count FROM stock_transfer_items GROUP BY transfer",
    ).map((row) => [row.transfer, Number(row.count)]),
  );
}

export function listTransfers(
  sql: SqlStorage,
  filters: { status?: string; from_location?: string; to_location?: string },
): TransferSummary[] {
  const where: string[] = [];
  const params: SqlStorageValue[] = [];
  if (filters.status) {
    where.push("status = ?");
    params.push(filters.status);
  }
  if (filters.from_location) {
    where.push("from_location = ?");
    params.push(filters.from_location);
  }
  if (filters.to_location) {
    where.push("to_location = ?");
    params.push(filters.to_location);
  }
  const rows = all<SqlRow>(
    sql,
    `SELECT * FROM stock_transfers ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created DESC`,
    ...params,
  );
  const names = maps(sql);
  const counts = itemCounts(sql);
  return rows.map((row) => summary(row, names, counts));
}

export function getTransfer(sql: SqlStorage, id: string): TransferDetail {
  const row = one<SqlRow>(sql, "SELECT * FROM stock_transfers WHERE id = ?", id);
  if (!row) fail(404, "transfer not found");
  const items = all<{
    product: string;
    product_name: string;
    quantity: number;
    note: string;
  }>(sql, "SELECT * FROM stock_transfer_items WHERE transfer = ?", id);
  const products = new Map(
    all<{ id: string; sku: string; selling_price: number }>(
      sql,
      "SELECT id, sku, selling_price FROM products",
    ).map((p) => [p.id, p]),
  );
  const base = summary(row, maps(sql), itemCounts(sql));
  const { item_count: _itemCount, ...header } = base;
  return {
    ...header,
    items: items.map((item) => ({
      product_id: item.product,
      product_name: item.product_name,
      sku: products.get(item.product)?.sku ?? "",
      selling_price: Number(products.get(item.product)?.selling_price ?? 0),
      quantity: Number(item.quantity),
      note: item.note,
    })),
  };
}

export function createTransfer(
  sql: SqlStorage,
  input: Record<string, unknown>,
  user: CurrentUser,
): { transfer_id: string; transfer_number: string } {
  const from = text(input.from_location);
  const to = text(input.to_location);
  const notes = text(input.notes);
  const rawBatchIds = Array.isArray(input.batch_ids)
    ? input.batch_ids.filter((v): v is string => typeof v === "string")
    : [];
  const rawItems = Array.isArray(input.items) ? input.items : [];
  if (!from || !to) fail(400, "from_location and to_location are required");
  if (from === to) fail(400, "from_location and to_location must be different");
  if (rawItems.length === 0) fail(400, "items cannot be empty");
  const items: TransferItemInput[] = rawItems.map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const quantity = Number(item.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) fail(400, "all item quantities must be positive");
    return {
      product_id: text(item.product_id),
      quantity,
      note: text(item.note),
    };
  });

  for (const batchId of rawBatchIds) {
    if (!one(sql, "SELECT id FROM stock_batches WHERE id = ?", batchId)) {
      fail(422, `stock bill ${batchId} not found`);
    }
  }
  for (const item of items) {
    const product = one<{ name: string }>(sql, "SELECT name FROM products WHERE id = ?", item.product_id);
    if (!product) fail(422, `product ${item.product_id} not found`);
    const stock = one<{ quantity: number }>(
      sql,
      "SELECT quantity FROM stock WHERE product = ? AND location = ?",
      item.product_id,
      from,
    );
    if (!stock) {
      fail(422, `no stock record for "${product.name}" at source location — add stock first`);
    }
    if (Number(stock.quantity) < item.quantity) {
      fail(
        422,
        `insufficient stock for "${product.name}" at source (available: ${Number(stock.quantity).toFixed(2)}, requested: ${item.quantity.toFixed(2)})`,
      );
    }
  }

  const transferNumber = nextTransferNumber(sql);
  const transferId = newId();
  sql.exec(
    `INSERT INTO stock_transfers
       (id, transfer_number, from_location, to_location, status, notes, batch_ids, created_by)
     VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    transferId,
    transferNumber,
    from,
    to,
    notes,
    JSON.stringify(rawBatchIds),
    user.id,
  );
  for (const item of items) {
    const product = one<{ id: string; name: string }>(
      sql,
      "SELECT id, name FROM products WHERE id = ?",
      item.product_id,
    );
    if (!product) fail(422, `product ${item.product_id} not found`);
    sql.exec(
      `INSERT INTO stock_transfer_items (id, transfer, product, product_name, quantity, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
      newId(),
      transferId,
      product.id,
      product.name,
      item.quantity,
      item.note,
    );
  }
  writeLog(sql, {
    message: `POST /api/custom/transfers/create — ${transferNumber} created`,
    status_code: 201,
    details: `From: ${from} → To: ${to} | Items: ${items.length}`,
    source: "stock",
    user_id: user.id,
  });
  return { transfer_id: transferId, transfer_number: transferNumber };
}

export function completeTransfer(
  sql: SqlStorage,
  id: string,
  user: CurrentUser,
): { status: "completed" } {
  const transfer = one<{
    id: string;
    status: string;
    from_location: string;
    to_location: string;
    transfer_number: string;
  }>(sql, "SELECT * FROM stock_transfers WHERE id = ?", id);
  if (!transfer) fail(422, "transfer not found");
  if (transfer.status !== "pending") {
    fail(422, `only pending transfers can be completed (current status: ${transfer.status})`);
  }
  const items = all<{
    product: string;
    product_name: string;
    quantity: number;
  }>(sql, "SELECT * FROM stock_transfer_items WHERE transfer = ?", id);
  if (items.length === 0) fail(422, "transfer has no items");

  for (const item of items) {
    const quantity = Number(item.quantity);
    sql.exec(
      `UPDATE stock SET quantity = quantity - ?
       WHERE product = ? AND location = ? AND quantity - ? >= 0`,
      quantity,
      item.product,
      transfer.from_location,
      quantity,
    );
    if (changes(sql) === 0) {
      const exists = one<{ c: number }>(
        sql,
        "SELECT COUNT(*) AS c FROM stock WHERE product = ? AND location = ?",
        item.product,
        transfer.from_location,
      );
      if (Number(exists?.c ?? 0) === 0) {
        fail(422, `no stock record for "${item.product_name}" at source location — add stock first`);
      }
      fail(
        422,
        `insufficient stock for "${item.product_name}" at source (available: 0.00, requested: ${quantity.toFixed(2)})`,
      );
    }
    sql.exec(
      "UPDATE stock SET quantity = quantity + ? WHERE product = ? AND location = ?",
      quantity,
      item.product,
      transfer.to_location,
    );
    if (changes(sql) === 0) {
      sql.exec(
        "INSERT INTO stock (id, product, location, quantity) VALUES (?, ?, ?, ?)",
        newId(),
        item.product,
        transfer.to_location,
        quantity,
      );
    }
    sql.exec(
      `INSERT INTO stock_movements (id, product, location, type, quantity, reference, note)
       VALUES (?, ?, ?, 'transfer_out', ?, ?, ?)`,
      newId(),
      item.product,
      transfer.from_location,
      -quantity,
      transfer.transfer_number,
      `Transfer out — ${transfer.transfer_number}`,
    );
    sql.exec(
      `INSERT INTO stock_movements (id, product, location, type, quantity, reference, note)
       VALUES (?, ?, ?, 'transfer_in', ?, ?, ?)`,
      newId(),
      item.product,
      transfer.to_location,
      quantity,
      transfer.transfer_number,
      `Transfer in — ${transfer.transfer_number}`,
    );
  }
  sql.exec("UPDATE stock_transfers SET status = 'completed' WHERE id = ?", id);
  writeLog(sql, {
    message: `POST /api/custom/transfers/${id}/complete — ${transfer.transfer_number} completed`,
    status_code: 200,
    details: `From: ${transfer.from_location} → To: ${transfer.to_location} | Items: ${items.length}`,
    source: "stock",
    user_id: user.id,
  });
  return { status: "completed" };
}

export function cancelTransfer(
  sql: SqlStorage,
  id: string,
  user: CurrentUser,
): { status: "cancelled" } {
  const transfer = one<{ status: string; transfer_number: string }>(
    sql,
    "SELECT status, transfer_number FROM stock_transfers WHERE id = ?",
    id,
  );
  if (!transfer) fail(422, "transfer not found");
  if (transfer.status !== "pending") {
    fail(422, `only pending transfers can be cancelled (current status: ${transfer.status})`);
  }
  sql.exec("UPDATE stock_transfers SET status = 'cancelled' WHERE id = ?", id);
  writeLog(sql, {
    message: `POST /api/custom/transfers/${id}/cancel — ${transfer.transfer_number} cancelled`,
    status_code: 200,
    source: "stock",
    user_id: user.id,
  });
  return { status: "cancelled" };
}

export function deleteTransfer(
  sql: SqlStorage,
  id: string,
  user: CurrentUser,
): { status: "deleted" } {
  const transfer = one<{ transfer_number: string }>(
    sql,
    "SELECT transfer_number FROM stock_transfers WHERE id = ?",
    id,
  );
  if (!transfer) fail(422, "transfer not found");
  const count = one<{ c: number }>(
    sql,
    "SELECT COUNT(*) AS c FROM stock_transfer_items WHERE transfer = ?",
    id,
  );
  const items = Number(count?.c ?? 0);
  if (items > 0) {
    fail(
      422,
      `transfer ${transfer.transfer_number} still has ${items} item(s) — cannot delete an intact transfer`,
    );
  }
  sql.exec("DELETE FROM stock_transfers WHERE id = ?", id);
  writeLog(sql, {
    message: `POST /api/custom/transfers/${id}/delete — ${transfer.transfer_number} deleted (empty)`,
    status_code: 200,
    details: "Transfer had no line items — products were deleted",
    source: "stock",
    user_id: user.id,
  });
  return { status: "deleted" };
}
