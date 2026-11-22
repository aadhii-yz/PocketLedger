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

// Seed the accounts first, then create the second shop with the admin token.
const initialPayload = Object.entries(accounts).map(([key, account]) => ({
  ...account,
  assigned_shop: account.role === "pos" ? mainShop.id : "",
  _key: key,
}));
await admin("/seed-users", {
  method: "POST",
  body: JSON.stringify({ accounts: initialPayload }),
});

// The contract fixture expects a second shop for cross-shop rule assertions.
let secondShop = locations.find((l) => l.name === "Test Shop Two");
if (!secondShop) {
  const loginRes = await fetch(`${TARGET_URL}/api/collections/users/auth-with-password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      identity: accounts.admin.email,
      password: accounts.admin.password,
    }),
  });
  if (!loginRes.ok) throw new Error(`admin login failed: ${loginRes.status}`);
  const { token } = await loginRes.json();
  const created = await fetch(`${TARGET_URL}/api/custom/locations`, {
    method: "POST",
    headers: { authorization: token, "content-type": "application/json" },
    body: JSON.stringify({ name: "Test Shop Two", type: "shop", is_active: true }),
  });
  if (!created.ok) throw new Error(`create Test Shop Two failed: ${created.status}`);
  secondShop = await created.json();
}

const payload = Object.entries(accounts).map(([key, account]) => {
  const assigned_shop =
    account.role === "pos" ? (key === "pos2" ? secondShop.id : mainShop.id) : "";
  return { ...account, assigned_shop, _key: key };
});
const result = await admin("/seed-users", {
  method: "POST",
  body: JSON.stringify({ accounts: payload }),
});
console.log(JSON.stringify({ mainShop: mainShop.id, secondShop: secondShop.id, seeded: result }, null, 2));
