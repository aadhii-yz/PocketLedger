// WP-1.2: verify the Durable Object schema against backend/pb_schema.json.
// Run while a Worker (local or staging) is up:
//   node scripts/verify-schema.mjs

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const SCHEMA_FILE = resolve(ROOT, "backend/pb_schema.json");
const TARGET_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const TOKEN = process.env.IMPORT_TOKEN ?? "local-import-token";

const EXPECTED_TYPE = {
  bool: "INTEGER",
  number: "NUMERIC",
  json: "JSON",
  text: "TEXT",
  email: "TEXT",
  url: "TEXT",
  password: "TEXT",
  select: "TEXT",
  relation: "TEXT",
  file: "TEXT",
  autodate: "TEXT",
  date: "TEXT",
  editor: "TEXT",
};

const res = await fetch(`${TARGET_URL}/api/admin/schema`, {
  headers: { authorization: `Bearer ${TOKEN}` },
});
if (!res.ok) throw new Error(`schema request failed: ${res.status} ${await res.text()}`);
const target = await res.json();
const targetTables = new Map(target.tables.map((t) => [t.name, t]));

const collections = JSON.parse(readFileSync(SCHEMA_FILE, "utf8"));
const problems = [];

for (const collection of collections) {
  if (collection.name.startsWith("_")) continue;
  const table = targetTables.get(collection.name);
  if (!table) {
    problems.push(`${collection.name}: table missing`);
    continue;
  }
  const expectedFields = new Map(
    collection.fields.map((f) => [
      f.name,
      f.type === "relation" && (f.maxSelect ?? 1) > 1 ? "JSON" : EXPECTED_TYPE[f.type] ?? "TEXT",
    ]),
  );
  const actualFields = new Map(table.columns.map((c) => [c.name, c.type.toUpperCase()]));
  for (const [name, type] of expectedFields) {
    if (!actualFields.has(name)) {
      problems.push(`${collection.name}.${name}: column missing`);
      continue;
    }
    const actual = actualFields.get(name);
    if (actual !== type && !(type === "JSON" && actual === "TEXT")) {
      problems.push(`${collection.name}.${name}: expected ${type}, got ${actual}`);
    }
  }
  for (const name of actualFields.keys()) {
    if (!expectedFields.has(name)) {
      problems.push(`${collection.name}.${name}: unexpected column`);
    }
  }
  for (const ddl of collection.indexes ?? []) {
    const match = ddl.match(/\bINDEX\s+[`"]?([^`"\s(]+)[`"]?\s+ON/i);
    if (!match) continue;
    if (!table.indexes.includes(match[1])) {
      problems.push(`${collection.name}: index ${match[1]} missing`);
    }
  }
}

if (problems.length > 0) {
  console.error("schema verification FAILED");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `schema verification PASS: ${collections.filter((c) => !c.name.startsWith("_")).length} collections match pb_schema.json`,
);
