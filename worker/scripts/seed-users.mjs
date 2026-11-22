// WP-3.7 (brought forward for Gate 2): create deterministic accounts with
// fresh PBKDF2 hashes in an imported Durable Object.
//
// Usage: WORKER_URL=... IMPORT_TOKEN=... node scripts/seed-users.mjs

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const TARGET_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const TOKEN = process.env.IMPORT_TOKEN ?? "local-import-token";
const accounts = JSON.parse(
  readFileSync(resolve(ROOT, "worker/shared/test-accounts.json"), "utf8"),
);

async function admin(path, init = {}) {
  const res = await fetch(`${TARGET_URL}/api/admin${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) throw new Error(`${res.status} ${path}: ${JSON.stringify(body)}`);
  return body;
}

const locationsBody = await admin("/locations");
const locations = Array.isArray(locationsBody) ? locationsBody : locationsBody.data;
const mainShop = locations.find((l) => l.name === "Main Shop");
if (!mainShop) throw new Error("imported database has no Main Shop location");

const payload = Object.entries(accounts).map(([key, account]) => ({
  ...account,
  assigned_shop: account.role === "pos" ? mainShop.id : "",
  _key: key,
}));

const result = await admin("/seed-users", {
  method: "POST",
  body: JSON.stringify({ accounts: payload }),
});
console.log(JSON.stringify({ mainShop: mainShop.id, seeded: result }, null, 2));
