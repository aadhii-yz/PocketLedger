import {
  all,
  fail,
  newId,
  number,
  one,
  text,
  writeLog,
  type CurrentUser,
  type SqlRow,
} from "./util";

export interface LocationView {
  id: string;
  name: string;
  type: string;
  address: string;
  phone: string;
  is_active: boolean;
}

function locationView(row: SqlRow): LocationView {
  return {
    id: text(row.id),
    name: text(row.name),
    type: text(row.type),
    address: text(row.address),
    phone: text(row.phone),
    is_active: Number(row.is_active) === 1,
  };
}

export function listLocations(sql: SqlStorage, type: string): LocationView[] {
  const rows = all<SqlRow>(
    sql,
    type === "warehouse" || type === "shop"
      ? "SELECT * FROM locations WHERE is_active = 1 AND type = ? ORDER BY name"
      : "SELECT * FROM locations WHERE is_active = 1 ORDER BY name",
    ...(type === "warehouse" || type === "shop" ? [type] : []),
  );
  return rows.map(locationView);
}

export type LocationCreated = Omit<LocationView, "address" | "phone">;

export function createLocation(
  sql: SqlStorage,
  input: Record<string, unknown>,
): LocationCreated {
  const name = text(input.name);
  const type = text(input.type);
  if (!name) fail(400, "name is required");
  if (type !== "warehouse" && type !== "shop") {
    fail(400, "type must be 'warehouse' or 'shop'");
  }
  if (type === "warehouse") {
    const count = one<{ c: number }>(sql, "SELECT COUNT(*) AS c FROM locations WHERE type = 'warehouse'");
    if (Number(count?.c ?? 0) >= 1) fail(422, "only one warehouse is allowed");
  }
  const isActive = Object.hasOwn(input, "is_active") ? Number(input.is_active) === 1 : true;
  const id = newId();
  sql.exec(
    "INSERT INTO locations (id, name, type, address, phone, is_active) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    name,
    type,
    text(input.address),
    text(input.phone),
    isActive ? 1 : 0,
  );
  return { id, name, type, is_active: isActive };
}

export function updateLocation(sql: SqlStorage, input: Record<string, unknown>): LocationView {
  const id = text(input.id);
  const row = one<SqlRow>(sql, "SELECT * FROM locations WHERE id = ?", id);
  if (!row) fail(404, "location not found");
  if (Object.hasOwn(input, "type")) fail(400, "changing location type is not allowed");
  const next = {
    name: Object.hasOwn(input, "name") ? text(input.name) : text(row.name),
    address: Object.hasOwn(input, "address") ? text(input.address) : text(row.address),
    phone: Object.hasOwn(input, "phone") ? text(input.phone) : text(row.phone),
    is_active: Object.hasOwn(input, "is_active") ? Number(input.is_active) === 1 : Number(row.is_active) === 1,
  };
  sql.exec(
    "UPDATE locations SET name = ?, address = ?, phone = ?, is_active = ? WHERE id = ?",
    next.name,
    next.address,
    next.phone,
    next.is_active ? 1 : 0,
    id,
  );
  return { id, type: text(row.type), ...next };
}

export interface VendorView {
  id: string;
  name: string;
  phone: string;
  address: string;
  note: string;
  created: string;
}

function vendorView(row: SqlRow): VendorView {
  return {
    id: text(row.id),
    name: text(row.name),
    phone: text(row.phone),
    address: text(row.address),
    note: text(row.note),
    created: text(row.created),
  };
}

export function listVendors(sql: SqlStorage): VendorView[] {
  return all<SqlRow>(sql, "SELECT * FROM vendors ORDER BY name").map(vendorView);
}

export function createVendor(sql: SqlStorage, input: Record<string, unknown>): VendorView {
  const name = text(input.name).trim();
  if (!name) fail(400, "vendor name is required");
  const id = newId();
  sql.exec(
    "INSERT INTO vendors (id, name, phone, address, note) VALUES (?, ?, ?, ?, ?)",
    id,
    name,
    text(input.phone),
    text(input.address),
    text(input.note),
  );
  const row = one<SqlRow>(sql, "SELECT * FROM vendors WHERE id = ?", id);
  return vendorView(row ?? {});
}

export function updateVendor(sql: SqlStorage, input: Record<string, unknown>): VendorView {
  const id = text(input.id);
  const row = one<SqlRow>(sql, "SELECT * FROM vendors WHERE id = ?", id);
  if (!row) fail(404, "vendor not found");
  const name = text(input.name).trim();
  if (!name) fail(400, "vendor name is required");
  sql.exec(
    "UPDATE vendors SET name = ?, phone = ?, address = ?, note = ? WHERE id = ?",
    name,
    text(input.phone),
    text(input.address),
    text(input.note),
    id,
  );
  return vendorView({ ...row, name, phone: text(input.phone), address: text(input.address), note: text(input.note) });
}

export function deleteVendor(sql: SqlStorage, id: string): { status: "ok" } {
  const row = one<{ id: string }>(sql, "SELECT id FROM vendors WHERE id = ?", id);
  if (!row) fail(404, "vendor not found");
  const batches = one<{ c: number }>(
    sql,
    "SELECT COUNT(*) AS c FROM stock_batches WHERE vendor = ?",
    id,
  );
  if (Number(batches?.c ?? 0) > 0) {
    fail(422, "Cannot delete a vendor that has purchase batches. Batches keep the vendor history.");
  }
  sql.exec("DELETE FROM vendors WHERE id = ?", id);
  return { status: "ok" };
}

export interface UserView {
  id: string;
  email: string;
  role: string;
  name: string;
  assigned_shop: string;
  verified: boolean;
  created: string;
  lastResetSent: string;
}

export function listUsers(sql: SqlStorage): UserView[] {
  return all<SqlRow>(
    sql,
    "SELECT id, email, role, name, assigned_shop, verified, created FROM users ORDER BY created DESC",
  ).map((u) => ({
    id: text(u.id),
    email: text(u.email),
    role: text(u.role),
    name: text(u.name),
    assigned_shop: text(u.assigned_shop),
    verified: Number(u.verified) === 1,
    created: text(u.created),
    lastResetSent: "",
  }));
}

export function createLog(
  sql: SqlStorage,
  input: Record<string, unknown>,
  user: CurrentUser,
): { status: "ok" } {
  const level = text(input.level) || "INFO";
  const source = text(input.source) || "system";
  const message = text(input.message);
  if (!message) fail(400, "message is required");
  writeLog(sql, {
    level: level === "WARNING" || level === "ERROR" ? level : "INFO",
    message,
    status_code: number(input.status_code),
    details: text(input.details),
    source:
      source === "billing" || source === "stock" || source === "auth" || source === "system"
        ? source
        : "system",
    user_id: user.id,
  });
  return { status: "ok" };
}

export interface LogView {
  id: string;
  collectionId: string;
  collectionName: string;
  level: string;
  message: string;
  status_code: number;
  details: string;
  source: string;
  user_id: string;
  created: string;
}

export function listLogs(sql: SqlStorage): LogView[] {
  return all<SqlRow>(
    sql,
    `SELECT id, level, message, status_code, details, source, user_id, created
     FROM system_logs ORDER BY created DESC LIMIT 200`,
  ).map((l) => ({
    id: text(l.id),
    collectionId: "pbc_296900318",
    collectionName: "system_logs",
    level: text(l.level),
    message: text(l.message),
    status_code: Number(l.status_code),
    details: text(l.details),
    source: text(l.source),
    user_id: text(l.user_id),
    created: text(l.created),
  }));
}
