import type { Env } from "./env";
import { PUBLIC_TABLES } from "./ledger-do";

export interface BackupSummary {
  key: string;
  name: string;
  size: number;
  uploaded: string;
}

export function backupPrefix(env: Env): string {
  return `backups/${env.BACKUP_PREFIX ?? "local"}/`;
}

export function assertBackupKey(env: Env, key: string): string {
  const prefix = backupPrefix(env);
  if (!key.startsWith(prefix) || !key.endsWith(".ndjson") || key.includes("..")) {
    throw new Error("invalid backup key");
  }
  return key;
}

export async function listBackups(env: Env): Promise<BackupSummary[]> {
  if (!env.BACKUPS) throw new Error("backup bucket is not configured");
  const prefix = backupPrefix(env);
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BACKUPS.list({ prefix, cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  return objects
    .filter((object) => object.key.endsWith(".ndjson"))
    .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime())
    .map((object) => ({
      key: object.key,
      name: object.key.slice(prefix.length),
      size: object.size,
      uploaded: object.uploaded.toISOString(),
    }));
}

export interface ParsedBackup {
  rowsByTable: Map<string, Record<string, unknown>[]>;
}

function decodeValue(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.$base64 === "string") return record.$base64;
    return Object.fromEntries(
      Object.entries(record).map(([key, child]) => [key, decodeValue(child)]),
    );
  }
  if (Array.isArray(value)) return value.map(decodeValue);
  return value;
}

export function parseBackup(text: string): ParsedBackup {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length < 3) throw new Error("backup has no header, rows and footer");

  const header = JSON.parse(lines[0]) as {
    format?: unknown;
    tables?: unknown;
  };
  const footer = JSON.parse(lines.at(-1) ?? "{}") as {
    format?: unknown;
    tables?: Record<string, unknown>;
  };
  if (header.format !== "pocketledger-ndjson-v1") {
    throw new Error("not a pocketledger NDJSON export");
  }
  if (footer.format !== "pocketledger-ndjson-end" || !footer.tables) {
    throw new Error("backup footer is missing");
  }
  if (!Array.isArray(header.tables) || !header.tables.every((table) => typeof table === "string")) {
    throw new Error("backup header has no table list");
  }
  const tables = header.tables as string[];
  for (const table of PUBLIC_TABLES) {
    if (!tables.includes(table)) throw new Error(`backup is missing table ${table}`);
  }

  const rowsByTable = new Map<string, Record<string, unknown>[]>(
    tables.map((table) => [table, []]),
  );
  for (const line of lines.slice(1, -1)) {
    const parsed = JSON.parse(line) as { table?: unknown; row?: unknown };
    if (typeof parsed.table !== "string" || !rowsByTable.has(parsed.table)) {
      throw new Error("backup contains an unexpected table");
    }
    if (!parsed.row || typeof parsed.row !== "object" || Array.isArray(parsed.row)) {
      throw new Error("backup contains a malformed row");
    }
    const decoded = decodeValue(parsed.row);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new Error("backup contains a malformed row");
    }
    rowsByTable.get(parsed.table)?.push(decoded as Record<string, unknown>);
  }

  for (const table of tables) {
    const expected = Number(footer.tables[table] ?? 0);
    const actual = rowsByTable.get(table)?.length ?? 0;
    if (actual !== expected) {
      throw new Error(`${table}: header says ${actual}, footer says ${expected}`);
    }
  }

  return { rowsByTable };
}
