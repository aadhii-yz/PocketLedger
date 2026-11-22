// WP-1.3/WP-1.4: import the PocketBase snapshot into a fresh LedgerDO and
// reconcile source vs target.
//
// The target must be a locally running Worker (worker/scripts/start-local.sh)
// or a staging deployment with IMPORT_TOKEN configured. The import is chunked:
// begin -> stage chunks -> one transactional commit inside the Durable Object.
//
// Usage:
//   node scripts/import-snapshot.mjs [--db path] [--url url] [--token token]
//     [--storage path] [--chunk-size 500] [--dry-run] [--reconcile-only]

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}
const flag = (name) => args.includes(`--${name}`);

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DB_PATH = resolve(arg("db", join(ROOT, "temp/testDB/data.db")));
const TARGET_URL = arg("url", process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const TOKEN = arg("token", process.env.IMPORT_TOKEN ?? "local-import-token");
const STORAGE_PATH = resolve(arg("storage", join(DB_PATH, "../storage")));
const CHUNK_SIZE = Number(arg("chunk-size", "500"));
const DRY_RUN = flag("dry-run");
const RECONCILE_ONLY = flag("reconcile-only");
const REPORT_PATH = arg("report", null);

const JSON_COLUMNS = {
  products: ["details"],
  bills: ["items"],
  stock_transfers: ["batch_ids"],
};
const BOOLEAN_COLUMNS = {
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
const CONTENT_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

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
    const error = new Error(`${res.status} ${path}: ${message}`);
    error.status = res.status;
    error.body = body;
    throw error;
  }
  return body;
}

function openSource() {
  if (!existsSync(DB_PATH)) throw new Error(`snapshot not found: ${DB_PATH}`);
  return new DatabaseSync(DB_PATH, { readOnly: true });
}

function readStorage(dir) {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const collection of readdirSync(dir)) {
    const collectionDir = join(dir, collection);
    if (!statSync(collectionDir).isDirectory()) continue;
    for (const record of readdirSync(collectionDir)) {
      const recordDir = join(collectionDir, record);
      if (!statSync(recordDir).isDirectory()) continue;
      for (const filename of readdirSync(recordDir)) {
        const file = join(recordDir, filename);
        if (!statSync(file).isFile()) continue;
        const data = readFileSync(file);
        files.push({
          collection,
          record,
          filename,
          content_type: CONTENT_TYPES[extname(filename).toLowerCase()] ?? "application/octet-stream",
          size: data.length,
          data: data.toString("base64"),
        });
      }
    }
  }
  return files;
}

function hasTable(db, name) {
  return Boolean(
    db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function countRows(db, name) {
  return hasTable(db, name) ? Number(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c) : 0;
}

function sourceStats(db, schema, fileCount) {
  const tables = {};
  for (const { name } of schema.tables) {
    tables[name] = countRows(db, name);
  }
  tables.files = fileCount;
  const sums = {
    stock_quantity: Number(db.prepare("SELECT COALESCE(SUM(quantity),0) AS v FROM stock").get().v),
    bills_grand_total: Number(
      db.prepare("SELECT COALESCE(SUM(grand_total),0) AS v FROM bills").get().v,
    ),
    bill_returns_refund_total: Number(
      db.prepare("SELECT COALESCE(SUM(refund_total),0) AS v FROM bill_returns").get().v,
    ),
  };
  const maxBill = db.prepare("SELECT MAX(bill_number) AS v FROM bills").get().v;
  const maxTransfer = db.prepare("SELECT MAX(transfer_number) AS v FROM stock_transfers").get().v;
  const inactive = Number(
    db.prepare("SELECT COUNT(*) AS c FROM products WHERE is_active = 0").get().c,
  );
  return {
    tables,
    sums,
    max_bill_number: maxBill ?? null,
    max_transfer_number: maxTransfer ?? null,
    inactive_products: inactive,
  };
}

function validateRow(table, row) {
  for (const column of JSON_COLUMNS[table] ?? []) {
    const value = row[column];
    if (value === null || value === undefined || value === "") continue;
    if (typeof value !== "string") throw new Error(`${table}.${column} is not JSON text`);
    try {
      JSON.parse(value);
    } catch {
      throw new Error(`${table}.${column} contains invalid JSON`);
    }
  }
  for (const column of BOOLEAN_COLUMNS[table] ?? []) {
    const value = row[column];
    if (value !== 0 && value !== 1 && value !== null) {
      throw new Error(`${table}.${column} is not 0/1 (got ${JSON.stringify(value)})`);
    }
  }
}

async function importSnapshot(schema, files) {
  const db = openSource();
  try {
    const counts = {};
    for (const { name } of schema.tables) counts[name] = countRows(db, name);

    if (DRY_RUN) {
      console.log("dry run: source counts", JSON.stringify(counts, null, 2));
      console.log("dry run: files", files.length);
      return;
    }

    console.log(`begin import from ${DB_PATH}`);
    const begin = await admin("/import/begin", {
      method: "POST",
      body: JSON.stringify({ source: DB_PATH }),
    });
    console.log(`  ${JSON.stringify(begin)}`);

    for (const { name } of schema.tables) {
      if (name === "users") {
        console.log(`  skip users (re-created separately): source ${counts[name]}`);
        continue;
      }
      if (name === "files") continue; // imported from the storage directory below
      if (!hasTable(db, name)) continue;
      const rows = db.prepare(`SELECT * FROM "${name}"`).all().map((r) => ({ ...r }));
      for (const row of rows) validateRow(name, row);
      for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
        const chunk = rows.slice(i, i + CHUNK_SIZE);
        const result = await admin("/import/chunk", {
          method: "POST",
          body: JSON.stringify({ table: name, rows: chunk }),
        });
        if (!result.ok) throw new Error(`chunk rejected for ${name}: ${JSON.stringify(result)}`);
      }
      if (rows.length > 0) console.log(`  staged ${name}: ${rows.length}`);
    }

    if (files.length > 0) {
      for (let i = 0; i < files.length; i += CHUNK_SIZE) {
        await admin("/import/chunk", {
          method: "POST",
          body: JSON.stringify({ table: "files", rows: files.slice(i, i + CHUNK_SIZE) }),
        });
      }
      console.log(`  staged files: ${files.length}`);
    }

    const committed = await admin("/import/commit", { method: "POST" });
    console.log(`commit: ${JSON.stringify(committed)}`);
    return committed;
  } finally {
    db.close();
  }
}

function report(source, target, schema) {
  const rows = [];
  let failures = 0;
  for (const { name } of schema.tables) {
    const s = source.tables[name] ?? 0;
    const t = target.tables[name] ?? 0;
    const skip = name === "users";
    const ok = skip || s === t;
    if (!ok) failures++;
    rows.push([name, s, t, skip ? "recreated" : ok ? "ok" : "MISMATCH"]);
  }
  const sums = [
    ["sum(stock.quantity)", source.sums.stock_quantity, target.sums.stock_quantity],
    ["sum(bills.grand_total)", source.sums.bills_grand_total, target.sums.bills_grand_total],
    [
      "sum(bill_returns.refund_total)",
      source.sums.bill_returns_refund_total,
      target.sums.bill_returns_refund_total,
    ],
  ];
  for (const [label, s, t] of sums) {
    const ok = Math.abs(s - t) < 0.000001;
    if (!ok) failures++;
    rows.push([label, s, t, ok ? "ok" : "MISMATCH"]);
  }
  const scalars = [
    ["max(bill_number)", source.max_bill_number, target.max_bill_number],
    ["max(transfer_number)", source.max_transfer_number, target.max_transfer_number],
    ["inactive products", source.inactive_products, target.inactive_products],
  ];
  for (const [label, s, t] of scalars) {
    const ok = s === t;
    if (!ok) failures++;
    rows.push([label, s, t, ok ? "ok" : "MISMATCH"]);
  }

  console.log("\nReconciliation");
  console.log(
    ["metric", "source", "target", "status"]
      .map((h) => h.padEnd(32))
      .join(" "),
  );
  for (const row of rows) {
    console.log(row.map((v, i) => String(v).padEnd(i === 0 ? 32 : 14)).join(" "));
  }
  const verdict = failures === 0 ? "PASS" : `FAIL (${failures} mismatches)`;
  if (REPORT_PATH) {
    const markdown = [
      "# Phase 1 import reconciliation",
      "",
      `Source: \`${relative(ROOT, DB_PATH)}\``,
      `Target: \`${TARGET_URL}\``,
      "",
      "| metric | source | target | status |",
      "| --- | --- | --- | --- |",
      ...rows.map((r) => `| ${r.join(" | ")} |`),
      "",
      `**${verdict}**`,
      "",
      "Users are not imported: they are re-created with fresh PBKDF2 hashes (WP-3.7).",
      "",
    ].join("\n");
    writeFileSync(resolve(ROOT, REPORT_PATH), markdown);
    console.log(`wrote ${REPORT_PATH}`);
  }
  console.log(`\n${verdict}`);
  return failures === 0;
}

async function main() {
  const schema = await admin("/schema");
  const db = openSource();
  let source;
  try {
    const files = readStorage(STORAGE_PATH);
    source = sourceStats(db, schema, files.length);
    if (RECONCILE_ONLY) {
      const target = await admin("/stats");
      const ok = report(source, target, schema);
      process.exitCode = ok ? 0 : 1;
      return;
    }
    await importSnapshot(schema, files);
  } finally {
    db.close();
  }
  const target = await admin("/stats");
  const ok = report(source, target, schema);
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
