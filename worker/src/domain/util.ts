export type SqlRow = Record<string, SqlStorageValue>;

export class DomainError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export function fail(status: number, message: string): never {
  throw new DomainError(status, message);
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** PocketBase-compatible 15-character lowercase id. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  let id = "";
  for (const byte of bytes) id += ID_ALPHABET[byte % ID_ALPHABET.length];
  return id;
}

/** PocketBase storage timestamp: 2026-01-01 10:00:00.000Z */
export function now(): string {
  return new Date().toISOString().replace("T", " ");
}

/** Batch labels historically use the server's local (IST) calendar day. */
export function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function changes(sql: SqlStorage): number {
  return Number(sql.exec<{ c: number }>("SELECT changes() AS c").one().c);
}

export function one<T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  query: string,
  ...bindings: SqlStorageValue[]
): T | undefined {
  return sql.exec<T>(query, ...bindings).toArray()[0];
}

export function all<T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  query: string,
  ...bindings: SqlStorageValue[]
): T[] {
  return sql.exec<T>(query, ...bindings).toArray();
}

export function number(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function boolInt(value: unknown): number {
  return value === true || value === 1 || value === "1" ? 1 : 0;
}

export interface CurrentUser {
  id: string;
  role: string;
  assigned_shop: string;
  email: string;
  name: string;
}

export function writeLog(
  sql: SqlStorage,
  input: {
    level?: "INFO" | "WARNING" | "ERROR";
    message: string;
    status_code?: number;
    details?: string;
    source?: "billing" | "stock" | "auth" | "system";
    user_id?: string;
  },
): void {
  sql.exec(
    `INSERT INTO system_logs (id, level, message, status_code, details, source, user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    newId(),
    input.level ?? "INFO",
    input.message,
    input.status_code ?? 0,
    input.details ?? "",
    input.source ?? "system",
    input.user_id ?? "",
  );
}

export function formatMoney(n: number): string {
  return n.toFixed(2);
}
