// Restore a nightly NDJSON export into an EMPTY Worker/DO.
//
// Usage:
//   WORKER_URL=https://... IMPORT_TOKEN=... \
//     node scripts/restore-export.mjs --file backup.ndjson
//
// This is a full restore: unlike a PocketBase import, it includes `users`
// because the Worker export contains PBKDF2 password hashes. Restore into a
// fresh DO; the server refuses non-empty databases.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const fileIndex = args.indexOf("--file");
const FILE = fileIndex >= 0 ? args[fileIndex + 1] : process.env.BACKUP_FILE;
if (!FILE) throw new Error("pass --file <backup.ndjson> or set BACKUP_FILE");

const TARGET_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const TOKEN = process.env.IMPORT_TOKEN ?? "local-import-token";
const CHUNK_SIZE = Number(process.env.CHUNK_SIZE ?? "500");

async function admin(path, init = {}) {
  const res = await fetch(`${TARGET_URL}/api/admin${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const message = body && typeof body === "object" ? body.error ?? body.message : body;
    throw new Error(`${res.status} ${path}: ${message}`);
  }
  return body;
}

function decodeValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (typeof value.$base64 === "string") return value.$base64;
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = decodeValue(child);
    return out;
  }
  if (Array.isArray(value)) return value.map(decodeValue);
  return value;
}

const lines = readFileSync(resolve(FILE), "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "");
if (lines.length < 3) throw new Error("backup has no header, rows and footer");

const header = JSON.parse(lines[0]);
const footer = JSON.parse(lines.at(-1));
if (header.format !== "pocketledger-ndjson-v1") throw new Error("not a pocketledger NDJSON export");
if (footer.format !== "pocketledger-ndjson-end") throw new Error("backup footer is missing");
if (!Array.isArray(header.tables)) throw new Error("backup header has no table list");

const rowsByTable = new Map(header.tables.map((table) => [table, []]));
for (const line of lines.slice(1, -1)) {
  const parsed = JSON.parse(line);
  if (typeof parsed.table !== "string" || !parsed.row || typeof parsed.row !== "object") {
    throw new Error("malformed NDJSON row");
  }
  if (!rowsByTable.has(parsed.table)) throw new Error(`unexpected table: ${parsed.table}`);
  rowsByTable.get(parsed.table).push(decodeValue(parsed.row));
}

for (const table of header.tables) {
  const expected = Number(footer.tables?.[table] ?? 0);
  const actual = rowsByTable.get(table).length;
  if (actual !== expected) throw new Error(`${table}: header says ${actual}, footer says ${expected}`);
}

console.log(`restoring ${FILE} to ${TARGET_URL}`);
const begin = await admin("/import/begin", {
  method: "POST",
  body: JSON.stringify({ source: `ndjson:${FILE}`, include_users: true }),
});
console.log(`  ${JSON.stringify(begin)}`);

for (const table of header.tables) {
  const rows = rowsByTable.get(table);
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const result = await admin("/import/chunk", {
      method: "POST",
      body: JSON.stringify({ table, rows: rows.slice(i, i + CHUNK_SIZE) }),
    });
    if (!result.ok) throw new Error(`chunk rejected for ${table}: ${JSON.stringify(result)}`);
  }
  if (rows.length > 0) console.log(`  staged ${table}: ${rows.length}`);
}

const committed = await admin("/import/commit", { method: "POST" });
console.log(`commit: ${JSON.stringify(committed)}`);

for (const table of header.tables) {
  const expected = Number(footer.tables?.[table] ?? 0);
  const actual = Number(committed.inserted?.[table] ?? 0);
  if (actual !== expected) throw new Error(`${table}: restored ${actual}, expected ${expected}`);
}
console.log("RESTORE PASS");
