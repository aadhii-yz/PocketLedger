import { COLLECTIONS, COLLECTION_BY_ID, rolesFor, type CollectionSpec } from "./pb-schema";
import { FilterError, parseFilter, parseSort } from "./filter";
import type { CurrentUser } from "./domain/util";
import { newId, now, one } from "./domain/util";

const MAX_PER_PAGE = 1000;
const MAX_LOGO_BYTES = 512 * 1024;

export class PbError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "PbError";
  }

  get body(): { status: number; message: string; data: Record<string, unknown> } {
    return { status: this.status, message: this.message, data: this.data };
  }
}

export interface StoredFile {
  filename: string;
  contentType: string;
  bytes: ArrayBuffer;
}

export interface RecordQuery {
  filter: string;
  sort: string;
  expand: string;
  fields: string;
  page: number;
  perPage: number;
}

export interface RecordInput {
  body: Record<string, unknown>;
  file?: StoredFile;
}

export interface ListResult {
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  items: Record<string, unknown>[];
}

export interface FileResult {
  contentType: string;
  bytes: ArrayBuffer;
}

type Row = Record<string, SqlStorageValue>;
type FieldErrors = Record<string, { code: string; message: string }>;
type WriteOp = "create" | "update" | "delete";

function specFor(collection: string): CollectionSpec {
  const spec = COLLECTIONS[collection];
  if (!spec) throw notFound();
  return spec;
}

function notFound(): PbError {
  return new PbError(404, "The requested resource wasn't found.");
}

function badRequest(): PbError {
  return new PbError(400, "Something went wrong while processing your request.");
}

function createFailed(data: FieldErrors = {}): PbError {
  return new PbError(400, "Failed to create record.", data);
}

function updateFailed(data: FieldErrors = {}): PbError {
  return new PbError(400, "Failed to update record.", data);
}

function validationError(op: "create" | "update", data: FieldErrors): PbError {
  return op === "create" ? createFailed(data) : updateFailed(data);
}

function hasRole(user: CurrentUser | null, roles: readonly string[] | null): boolean {
  return Boolean(user && roles && roles.includes(user.role));
}

function readFragment(spec: CollectionSpec, user: CurrentUser | null): { sql: string; params: SqlStorageValue[] } | null {
  switch (spec.read) {
    case "public":
      return { sql: "1", params: [] };
    case "auth":
      return user ? { sql: "1", params: [] } : null;
    case "admin":
      return hasRole(user, ["admin"]) ? { sql: "1", params: [] } : null;
    case "adminManager":
      return hasRole(user, ["admin", "manager"]) ? { sql: "1", params: [] } : null;
    case "stock":
      return hasRole(user, ["admin", "manager", "stock_entry"]) ? { sql: "1", params: [] } : null;
    case "billsOwn":
      if (!user) return null;
      if (hasRole(user, ["admin", "manager"])) return { sql: "1", params: [] };
      return { sql: '"created_by" = ?', params: [user.id] };
  }
}

function canWrite(spec: CollectionSpec, op: WriteOp, user: CurrentUser | null, body: Record<string, unknown>): boolean {
  if (!user) return false;
  const rule = op === "create" ? spec.create : op === "update" ? spec.update : spec.delete;
  if (rule === "billsCreate") {
    if (user.role !== "pos") return true;
    return body.shop === user.assigned_shop;
  }
  const roles = rolesFor(rule);
  return roles !== null && roles.includes(user.role);
}

function coerceNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function coerceBool(value: unknown): number | null {
  if (value === true || value === 1 || value === "1" || value === "true") return 1;
  if (value === false || value === 0 || value === "0" || value === "false") return 0;
  return null;
}

function coerceJson(value: unknown): SqlStorageValue | undefined {
  if (value === null) return null;
  if (typeof value === "string") {
    if (value === "") return null;
    try {
      JSON.parse(value);
    } catch {
      return undefined;
    }
    return value;
  }
  return JSON.stringify(value);
}

function coerceValue(
  field: { kind: string },
  raw: unknown,
): { ok: true; value: SqlStorageValue } | { ok: false } {
  switch (field.kind) {
    case "number": {
      const value = coerceNumber(raw);
      return value === null ? { ok: false } : { ok: true, value };
    }
    case "bool": {
      const value = coerceBool(raw);
      return value === null ? { ok: false } : { ok: true, value };
    }
    case "json": {
      const value = coerceJson(raw);
      return value === undefined ? { ok: false } : { ok: true, value };
    }
    case "password":
    case "file":
      return { ok: true, value: raw === null || raw === undefined ? "" : String(raw) };
    default:
      if (raw === null || raw === undefined) return { ok: true, value: "" };
      if (typeof raw === "object") return { ok: false };
      return { ok: true, value: String(raw) };
  }
}

function parseExpand(expand: string, spec: CollectionSpec): string[][] {
  if (!expand.trim()) return [];
  const paths: string[][] = [];
  for (const raw of expand.split(",")) {
    const path = raw.trim();
    if (!path) continue;
    const parts = path.split(".");
    if (parts.length > 2) throw badRequest();
    const root = parts[0];
    if (!spec.relations[root]) throw badRequest();
    if (parts[1]) {
      const target = COLLECTIONS[spec.relations[root]];
      if (!target || !target.relations[parts[1]]) throw badRequest();
    }
    paths.push(parts);
  }
  return paths;
}

function parseFields(fields: string): string[] {
  return fields
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
}

function decodeJson(raw: SqlStorageValue): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function serialize(spec: CollectionSpec, row: Row): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: String(row.id ?? ""),
    collectionId: spec.id,
    collectionName: spec.name,
  };
  if (spec.created) out.created = String(row.created ?? "");
  if (spec.updated) out.updated = String(row.updated ?? "");
  for (const [name, field] of Object.entries(spec.fields)) {
    if (name === "password" || name === "passwordConfirm") continue;
    const raw = row[name];
    switch (field.kind) {
      case "number":
        out[name] = Number(raw ?? 0);
        break;
      case "bool":
        out[name] = Boolean(Number(raw ?? 0));
        break;
      case "json":
        out[name] = decodeJson(raw);
        break;
      default:
        out[name] = raw === null || raw === undefined ? "" : String(raw);
        break;
    }
  }
  if (spec.name === "users") out.lastResetSent = "";
  return out;
}

function expandRecord(
  sql: SqlStorage,
  spec: CollectionSpec,
  row: Row,
  paths: string[][],
): Record<string, unknown> {
  const grouped = new Map<string, string[][]>();
  for (const path of paths) {
    const root = path[0];
    const rest = path.slice(1);
    const list = grouped.get(root);
    if (list) list.push(rest);
    else grouped.set(root, [rest]);
  }
  const expand: Record<string, unknown> = {};
  for (const [root, nested] of grouped) {
    const targetName = spec.relations[root];
    if (!targetName) throw badRequest();
    const id = row[root];
    if (typeof id !== "string" || !id) {
      expand[root] = null;
      continue;
    }
    const target = specFor(targetName);
    const targetRow = one<Row>(sql, `SELECT * FROM "${target.name}" WHERE id = ?`, id);
    if (!targetRow) {
      expand[root] = null;
      continue;
    }
    const record = serialize(target, targetRow);
    const childPaths = nested.filter((path) => path.length > 0);
    if (childPaths.length > 0) {
      record.expand = expandRecord(sql, target, targetRow, childPaths);
    }
    expand[root] = record;
  }
  return expand;
}

function present(
  sql: SqlStorage,
  spec: CollectionSpec,
  row: Row,
  fields: string,
  expand: string,
): Record<string, unknown> {
  const out = serialize(spec, row);
  if (fields) {
    const requested = new Set(parseFields(fields));
    for (const key of Object.keys(out)) {
      if (!requested.has(key)) delete out[key];
    }
  }
  if (expand) out.expand = expandRecord(sql, spec, row, parseExpand(expand, spec));
  return out;
}

function envelope(page: number, perPage: number, totalItems: number, items: Record<string, unknown>[]): ListResult {
  return {
    page,
    perPage,
    totalItems,
    totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / perPage),
    items,
  };
}

export function listRecords(
  sql: SqlStorage,
  collection: string,
  query: RecordQuery,
  user: CurrentUser | null,
): ListResult {
  const spec = specFor(collection);
  const page = Math.max(1, Math.trunc(query.page || 1));
  const perPage = Math.min(MAX_PER_PAGE, Math.max(1, Math.trunc(query.perPage || 30)));
  const access = readFragment(spec, user);
  if (!access) return envelope(page, perPage, 0, []);
  let where = access.sql;
  const params = [...access.params];
  try {
    if (query.filter.trim()) {
      const filter = parseFilter(query.filter, spec);
      where = `(${where}) AND (${filter.sql})`;
      params.push(...filter.params);
    }
  } catch (err) {
    if (err instanceof FilterError) throw badRequest();
    throw err;
  }
  let order = "";
  try {
    order = parseSort(query.sort, spec);
  } catch (err) {
    if (err instanceof FilterError) throw badRequest();
    throw err;
  }
  const totalItems = Number(
    sql.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM "${spec.name}" WHERE ${where}`, ...params).one().c,
  );
  const rows = sql
    .exec<Row>(
      `SELECT * FROM "${spec.name}" WHERE ${where}${order} LIMIT ? OFFSET ?`,
      ...params,
      perPage,
      (page - 1) * perPage,
    )
    .toArray();
  const items = rows.map((row) => present(sql, spec, row, query.fields, query.expand));
  return envelope(page, perPage, totalItems, items);
}

export function getRecord(
  sql: SqlStorage,
  collection: string,
  id: string,
  query: Pick<RecordQuery, "expand" | "fields">,
  user: CurrentUser | null,
): Record<string, unknown> {
  const spec = specFor(collection);
  const access = readFragment(spec, user);
  if (!access) throw notFound();
  const row = one<Row>(
    sql,
    `SELECT * FROM "${spec.name}" WHERE id = ? AND (${access.sql})`,
    id,
    ...access.params,
  );
  if (!row) throw notFound();
  return present(sql, spec, row, query.fields, query.expand);
}

function collectValues(
  spec: CollectionSpec,
  body: Record<string, unknown>,
  op: "create" | "update",
): { values: Record<string, SqlStorageValue>; errors: FieldErrors } {
  const values: Record<string, SqlStorageValue> = {};
  const errors: FieldErrors = {};
  for (const [name, field] of Object.entries(spec.fields)) {
    if (name === "password" || name === "passwordConfirm") continue;
    if (name === "logo") continue;
    if (!Object.hasOwn(body, name)) continue;
    const raw = body[name];
    if (raw === undefined) continue;
    const coerced = coerceValue(field, raw);
    if (!coerced.ok) {
      errors[name] = { code: "validation_invalid_value", message: "Invalid value." };
      continue;
    }
    values[name] = coerced.value;
  }
  if (spec.name === "products" && op === "create" && !Object.hasOwn(values, "is_active")) {
    values.is_active = 1;
  }
  return { values, errors };
}

function validateValues(
  spec: CollectionSpec,
  values: Record<string, SqlStorageValue>,
  errors: FieldErrors,
  op: "create" | "update",
): void {
  for (const [name, field] of Object.entries(spec.fields)) {
    if (name === "password" || name === "passwordConfirm" || name === "logo") continue;
    const present = Object.hasOwn(values, name);
    if (field.required && (op === "create" || present)) {
      const value = values[name];
      if (value === undefined || value === null || value === "" || (field.kind === "number" && !Number.isFinite(Number(value)))) {
        errors[name] = { code: "validation_required", message: "Cannot be blank." };
        continue;
      }
    }
    if (field.kind === "select" && present) {
      const value = values[name];
      if (value !== "" && !field.values?.includes(String(value))) {
        errors[name] = { code: "validation_invalid_value", message: "Invalid value." };
      }
    }
  }
}

function uniqueError(field: string): FieldErrors {
  return { [field]: { code: "validation_not_unique", message: "Value must be unique." } };
}

function checkUnique(
  sql: SqlStorage,
  spec: CollectionSpec,
  values: Record<string, SqlStorageValue>,
  id: string | null,
): FieldErrors {
  const errors: FieldErrors = {};
  const add = (field: string, query: string, ...params: SqlStorageValue[]): void => {
    if (!Object.hasOwn(values, field)) return;
    const value = values[field];
    if (value === "" || value === null || value === undefined) return;
    const row = one<{ c: number }>(sql, query, ...params);
    if (Number(row?.c ?? 0) > 0) Object.assign(errors, uniqueError(field));
  };
  const suffix = id ? " AND id != ?" : "";
  const bind = (...base: SqlStorageValue[]): SqlStorageValue[] => (id ? [...base, id] : base);
  if (spec.name === "products") {
    add("sku", `SELECT COUNT(*) AS c FROM products WHERE sku = ?${suffix}`, ...bind(values.sku ?? ""));
    add("barcode", `SELECT COUNT(*) AS c FROM products WHERE barcode = ? AND barcode != ''${suffix}`, ...bind(values.barcode ?? ""));
  } else if (spec.name === "users") {
    add("email", `SELECT COUNT(*) AS c FROM users WHERE LOWER(email) = LOWER(?)${suffix}`, ...bind(values.email ?? ""));
  } else if (spec.name === "stock") {
    if (Object.hasOwn(values, "product") && Object.hasOwn(values, "location")) {
      add(
        "product",
        `SELECT COUNT(*) AS c FROM stock WHERE product = ? AND location = ?${suffix}`,
        ...bind(values.product ?? "", values.location ?? ""),
      );
    }
  } else if (spec.name === "bills") {
    add("bill_number", `SELECT COUNT(*) AS c FROM bills WHERE bill_number = ?${suffix}`, ...bind(values.bill_number ?? ""));
  } else if (spec.name === "stock_transfers") {
    add(
      "transfer_number",
      `SELECT COUNT(*) AS c FROM stock_transfers WHERE transfer_number = ?${suffix}`,
      ...bind(values.transfer_number ?? ""),
    );
  } else if (spec.name === "stock_batches") {
    add(
      "batch_number",
      `SELECT COUNT(*) AS c FROM stock_batches WHERE batch_number = ?${suffix}`,
      ...bind(values.batch_number ?? ""),
    );
  }
  return errors;
}

function hashError(message: string): FieldErrors {
  const match = /UNIQUE constraint failed: [A-Za-z_]+\.([A-Za-z_]+)/.exec(message);
  if (!match) return {};
  return uniqueError(match[1]);
}

function insertColumns(sql: SqlStorage, spec: CollectionSpec, values: Record<string, SqlStorageValue>, id: string): void {
  const columns: string[] = ["id"];
  const params: SqlStorageValue[] = [id];
  for (const [name, value] of Object.entries(values)) {
    columns.push(name);
    params.push(value);
  }
  sql.exec(
    `INSERT INTO "${spec.name}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns
      .map(() => "?")
      .join(", ")})`,
    ...params,
  );
}

function logoExtension(file: StoredFile): string {
  const fromName = /\.([A-Za-z0-9]{1,8})$/.exec(file.filename)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  if (file.contentType === "image/png") return "png";
  if (file.contentType === "image/jpeg") return "jpg";
  if (file.contentType === "image/webp") return "webp";
  if (file.contentType === "image/gif") return "gif";
  return "bin";
}

function newLogoName(file: StoredFile): string {
  return `logo_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}.${logoExtension(file)}`;
}

function deleteLogoFiles(sql: SqlStorage, record: string): void {
  sql.exec("DELETE FROM files WHERE collection = 'print_settings' AND record = ?", record);
}

function storeLogo(sql: SqlStorage, record: string, file: StoredFile, filename: string): void {
  sql.exec(
    `INSERT INTO files (collection, record, filename, content_type, size, data)
     VALUES ('print_settings', ?, ?, ?, ?, ?)`,
    record,
    filename,
    file.contentType,
    file.bytes.byteLength,
    file.bytes,
  );
}

export function createRecord(
  sql: SqlStorage,
  collection: string,
  input: RecordInput,
  user: CurrentUser | null,
  passwordHash: string | null,
): Record<string, unknown> {
  const spec = specFor(collection);
  if (!canWrite(spec, "create", user, input.body)) throw createFailed();
  const { values, errors } = collectValues(spec, input.body, "create");
  validateValues(spec, values, errors, "create");

  if (spec.name === "users") {
    const password = input.body.password;
    const confirm = input.body.passwordConfirm;
    if (typeof password !== "string" || password === "") {
      errors.password = { code: "validation_required", message: "Cannot be blank." };
    } else if (password !== confirm) {
      errors.passwordConfirm = { code: "validation_mismatch", message: "Does not match." };
    }
    if (!Object.hasOwn(values, "emailVisibility")) values.emailVisibility = 0;
    if (!Object.hasOwn(values, "verified")) values.verified = 0;
    if (!Object.hasOwn(values, "avatar")) values.avatar = "";
  }

  Object.assign(errors, checkUnique(sql, spec, values, null));
  if (Object.keys(errors).length > 0) throw validationError("create", errors);

  const id = newId();
  let logoName = "";
  if (spec.name === "print_settings" && input.file) {
    if (input.file.bytes.byteLength > MAX_LOGO_BYTES) {
      throw validationError("create", {
        logo: { code: "validation_max_file_size", message: "The file size exceeds the maximum allowed size." },
      });
    }
    logoName = newLogoName(input.file);
    values.logo = logoName;
  }

  try {
    insertColumns(sql, spec, values, id);
    if (spec.name === "users") {
      if (!passwordHash) {
        throw validationError("create", {
          password: { code: "validation_required", message: "Cannot be blank." },
        });
      }
      sql.exec(
        "UPDATE users SET password = ?, tokenKey = ? WHERE id = ?",
        passwordHash,
        newId(),
        id,
      );
    }
    if (spec.name === "print_settings" && input.file && logoName) {
      storeLogo(sql, id, input.file, logoName);
    }
  } catch (err) {
    if (err instanceof PbError) throw err;
    const data = hashError(err instanceof Error ? err.message : String(err));
    if (Object.keys(data).length > 0) throw createFailed(data);
    throw err;
  }
  const row = one<Row>(sql, `SELECT * FROM "${spec.name}" WHERE id = ?`, id);
  if (!row) throw createFailed();
  return serialize(spec, row);
}

export function updateRecord(
  sql: SqlStorage,
  collection: string,
  id: string,
  input: RecordInput,
  user: CurrentUser | null,
  passwordHash: string | null,
): Record<string, unknown> {
  const spec = specFor(collection);
  if (!canWrite(spec, "update", user, input.body)) throw notFound();
  const existing = one<Row>(sql, `SELECT * FROM "${spec.name}" WHERE id = ?`, id);
  if (!existing) throw notFound();
  const { values, errors } = collectValues(spec, input.body, "update");
  validateValues(spec, values, errors, "update");

  if (spec.name === "users") {
    if (Object.hasOwn(input.body, "password")) {
      const password = input.body.password;
      const confirm = input.body.passwordConfirm;
      if (typeof password !== "string" || password === "") {
        errors.password = { code: "validation_required", message: "Cannot be blank." };
      } else if (password !== confirm) {
        errors.passwordConfirm = { code: "validation_mismatch", message: "Does not match." };
      }
    }
  }

  Object.assign(errors, checkUnique(sql, spec, values, id));
  if (Object.keys(errors).length > 0) throw validationError("update", errors);

  let logoName = "";
  if (spec.name === "print_settings") {
    if (input.file) {
      if (input.file.bytes.byteLength > MAX_LOGO_BYTES) {
        throw validationError("update", {
          logo: { code: "validation_max_file_size", message: "The file size exceeds the maximum allowed size." },
        });
      }
      logoName = newLogoName(input.file);
      values.logo = logoName;
    } else if (Object.hasOwn(input.body, "logo") && input.body.logo === "") {
      values.logo = "";
    }
  }

  const columns = Object.keys(values);
  try {
    if (columns.length > 0) {
      sql.exec(
        `UPDATE "${spec.name}" SET ${columns.map((c) => `"${c}" = ?`).join(", ")} WHERE id = ?`,
        ...columns.map((c) => values[c]),
        id,
      );
    }
    if (spec.name === "users") {
      if (passwordHash) {
        sql.exec("UPDATE users SET password = ?, updated = ? WHERE id = ?", passwordHash, now(), id);
      } else {
        sql.exec("UPDATE users SET updated = ? WHERE id = ?", now(), id);
      }
    }
    if (spec.name === "print_settings") {
      if (input.file && logoName) {
        deleteLogoFiles(sql, id);
        storeLogo(sql, id, input.file, logoName);
      } else if (Object.hasOwn(input.body, "logo") && input.body.logo === "") {
        deleteLogoFiles(sql, id);
      }
    }
  } catch (err) {
    if (err instanceof PbError) throw err;
    const data = hashError(err instanceof Error ? err.message : String(err));
    if (Object.keys(data).length > 0) throw updateFailed(data);
    throw err;
  }
  const row = one<Row>(sql, `SELECT * FROM "${spec.name}" WHERE id = ?`, id);
  if (!row) throw notFound();
  return serialize(spec, row);
}

function productReferenced(sql: SqlStorage, id: string): boolean {
  for (const table of ["stock", "stock_movements", "bill_items", "bill_return_items", "stock_transfer_items"]) {
    const row = one<{ c: number }>(sql, `SELECT COUNT(*) AS c FROM "${table}" WHERE product = ?`, id);
    if (Number(row?.c ?? 0) > 0) return true;
  }
  return false;
}

export function deleteRecord(
  sql: SqlStorage,
  collection: string,
  id: string,
  user: CurrentUser | null,
): void {
  const spec = specFor(collection);
  if (!canWrite(spec, "delete", user, {})) throw notFound();
  const row = one<Row>(sql, `SELECT * FROM "${spec.name}" WHERE id = ?`, id);
  if (!row) throw notFound();

  if (spec.name === "products") {
    if (productReferenced(sql, id)) {
      sql.exec("UPDATE products SET is_active = 0 WHERE id = ?", id);
      return;
    }
  } else if (spec.name === "vendors") {
    const count = one<{ c: number }>(sql, "SELECT COUNT(*) AS c FROM stock_batches WHERE vendor = ?", id);
    if (Number(count?.c ?? 0) > 0) {
      throw new PbError(400, "Cannot delete a vendor that has purchase batches.");
    }
  } else if (spec.name === "locations") {
    const stock = one<{ c: number }>(sql, "SELECT COUNT(*) AS c FROM stock WHERE location = ?", id);
    const bills = one<{ c: number }>(sql, "SELECT COUNT(*) AS c FROM bills WHERE shop = ?", id);
    const transfers = one<{ c: number }>(
      sql,
      "SELECT COUNT(*) AS c FROM stock_transfers WHERE from_location = ? OR to_location = ?",
      id,
      id,
    );
    if (Number(stock?.c ?? 0) + Number(bills?.c ?? 0) + Number(transfers?.c ?? 0) > 0) {
      throw new PbError(400, "Cannot delete a location that has associated stock, bills, or transfers.");
    }
  }
  if (spec.name === "print_settings") deleteLogoFiles(sql, id);
  sql.exec(`DELETE FROM "${spec.name}" WHERE id = ?`, id);
}

export function getFile(
  sql: SqlStorage,
  collectionId: string,
  recordId: string,
  filename: string,
): FileResult | null {
  const collection = COLLECTION_BY_ID[collectionId];
  if (!collection) return null;
  const row = one<Row>(
    sql,
    "SELECT content_type, data FROM files WHERE collection = ? AND record = ? AND filename = ?",
    collection,
    recordId,
    filename,
  );
  if (!row) return null;
  const data = row.data;
  if (data instanceof ArrayBuffer) {
    return { contentType: String(row.content_type ?? "application/octet-stream"), bytes: data };
  }
  if (typeof data === "string") {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return { contentType: String(row.content_type ?? "application/octet-stream"), bytes: bytes.buffer };
  }
  return null;
}
