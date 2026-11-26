import { DurableObject } from "cloudflare:workers";
import initSql from "../migrations/0001_init.sql";
import type { Env } from "./env";
import type { CurrentUser } from "./domain/util";
import { DomainError, one, newId, now } from "./domain/util";
import { runOperation, TRANSACTIONAL_OPERATIONS } from "./domain/dispatch";
import { hashPassword } from "./auth";
import {
  createRecord as createRecordRow,
  deleteRecord as deleteRecordRow,
  getFile,
  getRecord,
  listRecords,
  updateRecord as updateRecordRow,
  PbError,
  type FileResult,
  type RecordInput,
  type RecordQuery,
} from "./records";

interface Migration {
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [{ name: "0001_init.sql", sql: initSql }];

/** Public tables, in dependency-friendly import order. */
export const PUBLIC_TABLES = [
  "locations",
  "users",
  "categories",
  "products",
  "vendors",
  "stock_batches",
  "stock_movements",
  "stock",
  "bills",
  "bill_items",
  "bill_returns",
  "bill_return_items",
  "stock_transfers",
  "stock_transfer_items",
  "system_logs",
  "print_settings",
  "files",
] as const;

type PublicTable = (typeof PUBLIC_TABLES)[number];

const IMPORT_TABLES = PUBLIC_TABLES.filter((t) => t !== "users");

/** Custom operations safe to serve while a restore lock is active. */
const READ_OPERATIONS: Record<string, true> = {
  "stock.alerts": true,
  "stock.movements": true,
  "batches.list": true,
  "batches.next": true,
  "batches.detail": true,
  "vendors.list": true,
  "transfers.list": true,
  "transfers.get": true,
  "stats.dashboard": true,
  "users.list": true,
  "logs.list": true,
  "locations.list": true,
  "barcode.get": true,
};

const BOOLEAN_COLUMNS: Record<string, string[]> = {
  locations: ["is_active"],
  users: ["is_active"],
  products: ["is_active"],
  print_settings: [
    "show_customer_info",
    "show_tax_breakdown",
    "barcode_show_sku",
    "barcode_show_price",
  ],
};

const JSON_COLUMNS: Record<string, string[]> = {
  products: ["details"],
  bills: ["items"],
  stock_transfers: ["batch_ids"],
};

type Cell = string | number | ArrayBuffer | null;

export interface BeginImportInput {
  source?: string;
  /** Restore mode: allow the users table (PB imports leave it out). */
  include_users?: boolean;
  /** Restore mode: replace existing rows atomically instead of requiring an empty DB. */
  replace?: boolean;
}

export interface BeginImportResult {
  ok: boolean;
  code?: "not_empty" | "bad_request" | "conflict";
  error?: string;
  source?: string;
  tables?: Record<string, number>;
}

export interface StageChunkResult {
  ok: boolean;
  code?: "bad_request" | "no_import";
  error?: string;
  staged?: number;
}

export interface ImportSnapshotResult {
  ok: boolean;
  code?: "bad_request" | "no_import" | "not_empty" | "mismatch";
  error?: string;
  inserted?: Record<string, number>;
}

export interface ColumnSchema {
  name: string;
  type: string;
  notnull: number;
  pk: number;
  [key: string]: string | number | ArrayBuffer | null;
}

export interface TableSchema {
  name: string;
  columns: ColumnSchema[];
  indexes: string[];
}

export type RpcResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; message: string; body?: unknown };

export interface UserAuthRecord extends CurrentUser {
  password: string;
  verified: number;
  created: string;
  updated: string;
}

export interface SeedAccount {
  id?: string;
  email: string;
  password: string;
  name: string;
  role: string;
  assigned_shop?: string;
}

export interface TargetStats {
  tables: Record<string, number>;
  sums: {
    stock_quantity: number;
    bills_grand_total: number;
    bill_returns_refund_total: number;
  };
  max_bill_number: string | null;
  max_transfer_number: string | null;
  inactive_products: number;
  migrations: string[];
}

interface StagedTableRow {
  table_name: string;
  count: number;
  [key: string]: string | number | ArrayBuffer | null;
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function normalizeCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  throw new Error(`unsupported cell type: ${typeof value}`);
}

export class LedgerDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  private migrate(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const applied = new Set(
      sql.exec<{ name: string }>("SELECT name FROM _migrations").toArray().map((r) => r.name),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue;
      this.ctx.storage.transactionSync(() => {
        sql.exec(migration.sql);
        sql.exec(
          "INSERT INTO _migrations (name, applied_at) VALUES (?, ?)",
          migration.name,
          new Date().toISOString().replace("T", " "),
        );
      });
    }
  }

  migrationStatus(): { applied: string[] } {
    return {
      applied: this.ctx.storage.sql
        .exec<{ name: string }>("SELECT name FROM _migrations ORDER BY name")
        .toArray()
        .map((r) => r.name),
    };
  }

  schemaInfo(): { tables: TableSchema[] } {
    return {
      tables: PUBLIC_TABLES.map((name) => ({
        name,
        columns: this.ctx.storage.sql
          .exec<ColumnSchema>(`PRAGMA table_info(${quoteIdent(name)})`)
          .toArray()
          .map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, pk: c.pk })),
        indexes: this.ctx.storage.sql
          .exec<{ name: string }>(`PRAGMA index_list(${quoteIdent(name)})`)
          .toArray()
          .map((i) => i.name),
      })),
    };
  }

  private columns(table: PublicTable): string[] {
    return this.ctx.storage.sql
      .exec<{ name: string }>(`PRAGMA table_info(${quoteIdent(table)})`)
      .toArray()
      .map((r) => r.name);
  }

  private count(table: PublicTable): number {
    const row = this.ctx.storage.sql
      .exec<{ c: number }>(`SELECT COUNT(*) AS c FROM ${quoteIdent(table)}`)
      .one();
    return Number(row.c);
  }

  tableCounts(): Record<string, number> {
    return Object.fromEntries(PUBLIC_TABLES.map((t) => [t, this.count(t)]));
  }

  private isEmpty(): boolean {
    return PUBLIC_TABLES.every((table) => this.count(table) === 0);
  }

  private meta(key: string): string | undefined {
    const rows = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM _import_meta WHERE key = ?", key)
      .toArray();
    return rows[0]?.value;
  }

  private restoreInProgress(): boolean {
    if (this.meta("replace") !== "1" || this.meta("open") !== "1") return false;
    const started = Date.parse(this.meta("replace_started") ?? "");
    if (Number.isFinite(started) && Date.now() - started > 10 * 60 * 1000) {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "DELETE FROM _import_meta WHERE key IN ('open', 'replace', 'replace_started')",
        );
      });
      return false;
    }
    return true;
  }

  private assertWritable(): void {
    if (this.restoreInProgress()) {
      throw new PbError(503, "database restore in progress; try again shortly");
    }
  }

  beginImport(input: BeginImportInput = {}): BeginImportResult {
    if (this.meta("open") === "1") {
      if (this.restoreInProgress() || this.meta("open") === "1") {
        return { ok: false, code: "conflict", error: "an import or restore is already in progress" };
      }
    }
    const replace = input.replace === true;
    if (!replace && !this.isEmpty()) {
      return {
        ok: false,
        code: "not_empty",
        error: "database is not empty; import refuses to overwrite existing rows",
        tables: this.tableCounts(),
      };
    }
    const source = input.source?.slice(0, 200) ?? "unknown";
    const includeUsers = input.include_users === true;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM _import_rows");
      this.ctx.storage.sql.exec("DELETE FROM _import_meta");
      this.ctx.storage.sql.exec(
        `INSERT INTO _import_meta (key, value) VALUES
           ('open', '1'), ('source', ?), ('include_users', ?), ('replace', ?),
           ('replace_started', ?)`,
        source,
        includeUsers ? "1" : "0",
        replace ? "1" : "0",
        replace ? new Date().toISOString() : "",
      );
    });
    return { ok: true, source, tables: this.tableCounts() };
  }

  stageImportChunk(table: string, rows: unknown[]): StageChunkResult {
    if (this.meta("open") !== "1") {
      return { ok: false, code: "no_import", error: "no import in progress" };
    }
    const importable =
      (IMPORT_TABLES as readonly string[]).includes(table) ||
      (table === "users" && this.meta("include_users") === "1");
    if (!importable) {
      return { ok: false, code: "bad_request", error: `table is not importable: ${table}` };
    }
    if (!Array.isArray(rows) || rows.length > 2000) {
      return { ok: false, code: "bad_request", error: "rows must be an array of at most 2000" };
    }
    const validColumns = new Set(this.columns(table as PublicTable));
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        return { ok: false, code: "bad_request", error: "each row must be an object" };
      }
      for (const key of Object.keys(row)) {
        if (!validColumns.has(key)) {
          return { ok: false, code: "bad_request", error: `unknown column ${table}.${key}` };
        }
      }
    }
    this.ctx.storage.transactionSync(() => {
      for (const row of rows) {
        this.ctx.storage.sql.exec(
          `INSERT INTO _import_rows (table_name, seq, row_json)
           VALUES (?, (SELECT COALESCE(MAX(seq), -1) + 1 FROM _import_rows WHERE table_name = ?), ?)`,
          table,
          table,
          JSON.stringify(row),
        );
      }
    });
    const staged = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM _import_rows WHERE table_name = ?", table)
      .one();
    return { ok: true, staged: Number(staged.c) };
  }

  importSnapshot(): ImportSnapshotResult {
    if (this.meta("open") !== "1") {
      return { ok: false, code: "no_import", error: "no import in progress" };
    }
    const staged = this.ctx.storage.sql
      .exec<StagedTableRow>(
        "SELECT table_name, COUNT(*) AS count FROM _import_rows GROUP BY table_name ORDER BY table_name",
      )
      .toArray();
    if (staged.length === 0) {
      return { ok: false, code: "bad_request", error: "no staged rows" };
    }

    const inserted: Record<string, number> = {};
    const includeUsers = this.meta("include_users") === "1";
    const replace = this.meta("replace") === "1";
    try {
      this.ctx.storage.transactionSync(() => {
        if (replace) {
          for (const table of PUBLIC_TABLES) {
            this.ctx.storage.sql.exec(`DELETE FROM ${quoteIdent(table)}`);
          }
        }
        for (const { table_name: table, count } of staged) {
          if (
            !(IMPORT_TABLES as readonly string[]).includes(table) &&
            !(table === "users" && includeUsers)
          ) {
            throw new Error(`table is not importable: ${table}`);
          }
          if (this.count(table as PublicTable) !== 0) {
            throw new Error(`table is not empty: ${table}`);
          }
          const rows = this.ctx.storage.sql
            .exec<{ row_json: string }>(
              "SELECT row_json FROM _import_rows WHERE table_name = ? ORDER BY seq",
              table,
            )
            .toArray()
            .map((r) => JSON.parse(r.row_json) as Record<string, unknown>);
          if (rows.length !== Number(count)) throw new Error(`staged count changed for ${table}`);

          const columns = this.columns(table as PublicTable);
          for (const row of rows) {
            const present = columns.filter((c) => c in row);
            if (present.length === 0) continue;
            const values = present.map((column) => this.cellFor(table, column, row[column]));
            this.ctx.storage.sql.exec(
              `INSERT INTO ${quoteIdent(table)} (${present.map(quoteIdent).join(", ")})
               VALUES (${present.map(() => "?").join(", ")})`,
              ...values,
            );
          }
          const actual = this.count(table as PublicTable);
          if (actual !== Number(count)) {
            throw new Error(`inserted ${actual} rows into ${table}, expected ${count}`);
          }
          inserted[table] = actual;
        }
        this.ctx.storage.sql.exec("DELETE FROM _import_rows");
        this.ctx.storage.sql.exec("DELETE FROM _import_meta");
      });
    } catch (err) {
      return {
        ok: false,
        code: "mismatch",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return { ok: true, inserted };
  }

  abortImport(): { ok: true } {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM _import_rows");
      this.ctx.storage.sql.exec("DELETE FROM _import_meta");
    });
    return { ok: true };
  }

  private cellFor(table: string, column: string, raw: unknown): Cell {
    let value = raw;
    if (BOOLEAN_COLUMNS[table]?.includes(column) && typeof value === "boolean") {
      value = value ? 1 : 0;
    }
    if (JSON_COLUMNS[table]?.includes(column) && value !== null) {
      if (typeof value === "string") {
        try {
          JSON.parse(value);
        } catch {
          throw new Error(`invalid JSON in ${table}.${column}`);
        }
      } else {
        value = JSON.stringify(value);
      }
    }
    if (table === "files" && column === "data") {
      if (typeof value !== "string") throw new Error("files.data must be base64 text");
      const binary = atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }
    return normalizeCell(value);
  }

  async custom(operation: string, payload: Record<string, unknown>, user: CurrentUser): Promise<RpcResult> {
    try {
      if (!READ_OPERATIONS[operation]) this.assertWritable();
      const execute = () => runOperation(this.ctx.storage.sql, operation, payload, user);
      const data = TRANSACTIONAL_OPERATIONS[operation]
        ? this.ctx.storage.transactionSync(execute)
        : execute();
      return { ok: true, data };
    } catch (err) {
      if (err instanceof DomainError) {
        return { ok: false, status: err.status, message: err.message };
      }
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return {
        ok: false,
        status: 500,
        message: err instanceof Error ? err.message : "internal error",
      };
    }
  }

  listRecords(collection: string, query: RecordQuery, user: CurrentUser | null): RpcResult {
    try {
      return { ok: true, data: listRecords(this.ctx.storage.sql, collection, query, user) };
    } catch (err) {
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return { ok: false, status: 500, message: err instanceof Error ? err.message : "internal error" };
    }
  }

  getRecord(
    collection: string,
    id: string,
    query: Pick<RecordQuery, "expand" | "fields">,
    user: CurrentUser | null,
  ): RpcResult {
    try {
      return { ok: true, data: getRecord(this.ctx.storage.sql, collection, id, query, user) };
    } catch (err) {
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return { ok: false, status: 500, message: err instanceof Error ? err.message : "internal error" };
    }
  }

  async createRecord(collection: string, input: RecordInput, user: CurrentUser | null): Promise<RpcResult> {
    try {
      this.assertWritable();
      const passwordHash = await this.passwordHashFor(collection, input);
      const data = this.ctx.storage.transactionSync(() =>
        createRecordRow(this.ctx.storage.sql, collection, input, user, passwordHash),
      );
      return { ok: true, data };
    } catch (err) {
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return { ok: false, status: 500, message: err instanceof Error ? err.message : "internal error" };
    }
  }

  async updateRecord(
    collection: string,
    id: string,
    input: RecordInput,
    user: CurrentUser | null,
  ): Promise<RpcResult> {
    try {
      this.assertWritable();
      const passwordHash = await this.passwordHashFor(collection, input);
      const data = this.ctx.storage.transactionSync(() =>
        updateRecordRow(this.ctx.storage.sql, collection, id, input, user, passwordHash),
      );
      return { ok: true, data };
    } catch (err) {
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return { ok: false, status: 500, message: err instanceof Error ? err.message : "internal error" };
    }
  }

  deleteRecord(collection: string, id: string, user: CurrentUser | null): RpcResult {
    try {
      this.assertWritable();
      this.ctx.storage.transactionSync(() =>
        deleteRecordRow(this.ctx.storage.sql, collection, id, user),
      );
      return { ok: true, data: null };
    } catch (err) {
      if (err instanceof PbError) {
        return { ok: false, status: err.status, message: err.message, body: err.body };
      }
      return { ok: false, status: 500, message: err instanceof Error ? err.message : "internal error" };
    }
  }

  getFile(collectionId: string, recordId: string, filename: string): FileResult | null {
    return getFile(this.ctx.storage.sql, collectionId, recordId, filename);
  }

  private async passwordHashFor(collection: string, input: RecordInput): Promise<string | null> {
    if (collection !== "users") return null;
    const password = input.body.password;
    if (typeof password !== "string" || password === "") return null;
    return hashPassword(password);
  }

  getUser(id: string): CurrentUser | null {
    const row = one<{
      id: string;
      email: string;
      name: string;
      role: string;
      assigned_shop: string;
    }>(
      this.ctx.storage.sql,
      "SELECT id, email, name, role, assigned_shop FROM users WHERE id = ?",
      id,
    );
    return row ? { ...row, assigned_shop: row.assigned_shop ?? "" } : null;
  }

  findUserByEmail(email: string): UserAuthRecord | null {
    const row = one<{
      id: string;
      email: string;
      password: string;
      name: string;
      role: string;
      assigned_shop: string;
      verified: number;
      created: string;
      updated: string;
    }>(this.ctx.storage.sql, "SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1", email);
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      password: row.password,
      name: row.name,
      role: row.role,
      assigned_shop: row.assigned_shop ?? "",
      verified: Number(row.verified),
      created: row.created,
      updated: row.updated,
    };
  }

  async seedUsers(accounts: SeedAccount[]): Promise<{ ok: true; users: string[] }> {
    const ids: string[] = [];
    for (const account of accounts) {
      const existing = one<{ id: string }>(
        this.ctx.storage.sql,
        "SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
        account.email,
      );
      const password = await hashPassword(account.password);
      if (existing) {
        this.ctx.storage.sql.exec(
          `UPDATE users SET email = ?, password = ?, name = ?, role = ?, assigned_shop = ?,
             verified = 1, updated = ? WHERE id = ?`,
          account.email,
          password,
          account.name,
          account.role,
          account.assigned_shop ?? "",
          now(),
          existing.id,
        );
        ids.push(existing.id);
      } else {
        const id = account.id ?? newId();
        this.ctx.storage.sql.exec(
          `INSERT INTO users (id, email, password, tokenKey, name, role, assigned_shop, verified, created, updated)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          id,
          account.email,
          password,
          newId(),
          account.name,
          account.role,
          account.assigned_shop ?? "",
          now(),
          now(),
        );
        ids.push(id);
      }
    }
    return { ok: true, users: ids };
  }

  adminStock(productId: string, locationId: string): unknown {
    return one(
      this.ctx.storage.sql,
      "SELECT id, product, location, quantity, low_stock_threshold FROM stock WHERE product = ? AND location = ?",
      productId,
      locationId,
    ) ?? null;
  }

  adminTransferItems(transferId: string): unknown {
    return this.ctx.storage.sql
      .exec("SELECT * FROM stock_transfer_items WHERE transfer = ?", transferId)
      .toArray();
  }

  adminCreateProduct(name: string, sku: string): unknown {
    const id = newId();
    this.ctx.storage.sql.exec(
      `INSERT INTO products (id, name, sku, barcode, category, unit, cost_price, selling_price,
         tax_rate, details, image, is_active)
       VALUES (?, ?, ?, '', '', '', 1, 2, 0, NULL, '', 1)`,
      id,
      name,
      sku,
    );
    return one(
      this.ctx.storage.sql,
      "SELECT id, name, sku, barcode, category, selling_price, cost_price, is_active FROM products WHERE id = ?",
      id,
    );
  }

  adminProducts(): unknown {
    return this.ctx.storage.sql
      .exec(
        "SELECT id, name, sku, barcode, category, selling_price, cost_price, is_active FROM products ORDER BY name",
      )
      .toArray();
  }

  adminBill(id: string): unknown {
    const bill = one(this.ctx.storage.sql, "SELECT * FROM bills WHERE id = ?", id);
    if (!bill) return null;
    const items = this.ctx.storage.sql
      .exec("SELECT * FROM bill_items WHERE bill = ? ORDER BY product_name", id)
      .toArray();
    return { bill, items };
  }

  adminDeleteTransferItem(id: string): { ok: true } {
    this.ctx.storage.sql.exec("DELETE FROM stock_transfer_items WHERE id = ?", id);
    return { ok: true };
  }

  async runMaintenance(prune = true, label?: string): Promise<{
    pruned_logs: number;
    export_key: string | null;
    export_bytes: number;
    tables: Record<string, number>;
  }> {
    const sql = this.ctx.storage.sql;
    const pruned = prune
      ? this.ctx.storage.transactionSync(() => {
          sql.exec("DELETE FROM system_logs WHERE created < datetime('now', '-90 days')");
          const row = sql.exec<{ c: number }>("SELECT changes() AS c").one();
          return Number(row.c);
        })
      : 0;

    const tables: Record<string, number> = {};
    const lines: string[] = [
      JSON.stringify({
        format: "pocketledger-ndjson-v1",
        created: now(),
        tables: PUBLIC_TABLES,
      }),
    ];
    for (const table of PUBLIC_TABLES) {
      const rows = sql.exec<Record<string, SqlStorageValue>>(`SELECT * FROM "${table}"`).toArray();
      tables[table] = rows.length;
      for (const row of rows) {
        const encoded: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          if (value instanceof ArrayBuffer) {
            const bytes = new Uint8Array(value);
            let raw = "";
            for (const byte of bytes) raw += String.fromCharCode(byte);
            encoded[key] = { $base64: btoa(raw) };
          } else {
            encoded[key] = value;
          }
        }
        lines.push(JSON.stringify({ table, row: encoded }));
      }
    }
    lines.push(JSON.stringify({ format: "pocketledger-ndjson-end", tables }));
    const body = `${lines.join("\n")}\n`;
    const bytes = new TextEncoder().encode(body);

    let exportKey: string | null = null;
    if (this.env.BACKUPS) {
      const prefix = this.env.BACKUP_PREFIX ?? "local";
      const date = new Date().toISOString().slice(0, 10);
      const safeLabel = label?.replaceAll(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
      exportKey = `backups/${prefix}/${date}${safeLabel ? `-${safeLabel}` : ""}.ndjson`;
      await this.env.BACKUPS.put(exportKey, bytes, {
        httpMetadata: { contentType: "application/x-ndjson" },
        customMetadata: { format: "pocketledger-ndjson-v1" },
      });
    }
    return { pruned_logs: pruned, export_key: exportKey, export_bytes: bytes.byteLength, tables };
  }

  targetStats(): TargetStats {
    const sql = this.ctx.storage.sql;
    const tables: Record<string, number> = {};
    for (const table of PUBLIC_TABLES) tables[table] = this.count(table);
    const stock = sql
      .exec<{ total: number }>("SELECT COALESCE(SUM(quantity), 0) AS total FROM stock")
      .one();
    const bills = sql
      .exec<{ total: number }>("SELECT COALESCE(SUM(grand_total), 0) AS total FROM bills")
      .one();
    const refunds = sql
      .exec<{ total: number }>(
        "SELECT COALESCE(SUM(refund_total), 0) AS total FROM bill_returns",
      )
      .one();
    const maxBill = sql.exec<{ n: string | null }>("SELECT MAX(bill_number) AS n FROM bills").one();
    const maxTransfer = sql
      .exec<{ n: string | null }>("SELECT MAX(transfer_number) AS n FROM stock_transfers")
      .one();
    const inactive = sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM products WHERE is_active = 0")
      .one();
    return {
      tables,
      sums: {
        stock_quantity: Number(stock.total),
        bills_grand_total: Number(bills.total),
        bill_returns_refund_total: Number(refunds.total),
      },
      max_bill_number: maxBill.n,
      max_transfer_number: maxTransfer.n,
      inactive_products: Number(inactive.c),
      migrations: this.migrationStatus().applied,
    };
  }
}
