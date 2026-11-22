import { DurableObject } from "cloudflare:workers";
import initSql from "../migrations/0001_init.sql";
import type { Env } from "./env";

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

  beginImport(input: BeginImportInput = {}): BeginImportResult {
    if (!this.isEmpty()) {
      return {
        ok: false,
        code: "not_empty",
        error: "database is not empty; import refuses to overwrite existing rows",
        tables: this.tableCounts(),
      };
    }
    const source = input.source?.slice(0, 200) ?? "unknown";
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM _import_rows");
      this.ctx.storage.sql.exec("DELETE FROM _import_meta");
      this.ctx.storage.sql.exec(
        "INSERT INTO _import_meta (key, value) VALUES ('open', '1'), ('source', ?)",
        source,
      );
    });
    return { ok: true, source, tables: this.tableCounts() };
  }

  stageImportChunk(table: string, rows: unknown[]): StageChunkResult {
    if (this.meta("open") !== "1") {
      return { ok: false, code: "no_import", error: "no import in progress" };
    }
    if (!(IMPORT_TABLES as readonly string[]).includes(table)) {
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
    try {
      this.ctx.storage.transactionSync(() => {
        for (const { table_name: table, count } of staged) {
          if (!(IMPORT_TABLES as readonly string[]).includes(table)) {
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
