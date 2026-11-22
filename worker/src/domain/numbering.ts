import { one, todayIst } from "./util";

function nextNumber(sql: SqlStorage, table: string, column: string, prefix: string): string {
  const row = one<{ max: number }>(
    sql,
    `SELECT COALESCE(MAX(CAST(SUBSTR(${column}, ${prefix.length + 1}) AS INTEGER)), 0) AS max FROM ${table}`,
  );
  return `${prefix}${String(Number(row?.max ?? 0) + 1).padStart(4, "0")}`;
}

export function nextBillNumber(sql: SqlStorage): string {
  return nextNumber(sql, "bills", "bill_number", "INV-");
}

export function nextTransferNumber(sql: SqlStorage): string {
  return nextNumber(sql, "stock_transfers", "transfer_number", "TRF-");
}

export function nextBatchNumber(sql: SqlStorage): string {
  const date = todayIst();
  const prefix = `PUR-${date}-`;
  const row = one<{ max: number }>(
    sql,
    "SELECT COALESCE(MAX(CAST(SUBSTR(batch_number, ?) AS INTEGER)), 0) AS max FROM stock_batches WHERE batch_number LIKE ?",
    prefix.length + 1,
    `${prefix}%`,
  );
  return `${prefix}${String(Number(row?.max ?? 0) + 1).padStart(3, "0")}`;
}

export function vendorBatchLabel(sql: SqlStorage, vendorName: string): string {
  const base = `${vendorName} - ${todayIst()}`;
  for (let suffix = 1; ; suffix++) {
    const candidate = suffix > 1 ? `${base}-${suffix}` : base;
    const row = one<{ c: number }>(
      sql,
      "SELECT COUNT(*) AS c FROM stock_batches WHERE batch_number = ?",
      candidate,
    );
    if (Number(row?.c ?? 0) === 0) return candidate;
  }
}

export function resolveBatchNumber(
  sql: SqlStorage,
  explicit: string,
  vendorName: string,
): string {
  if (explicit) return explicit;
  if (vendorName) return vendorBatchLabel(sql, vendorName);
  return nextBatchNumber(sql);
}
