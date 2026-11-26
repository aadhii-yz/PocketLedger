// Create production staff accounts with preserved source user IDs.
//
// The importer deliberately skips `users`. To keep bills.created_by,
// bill_returns.created_by and stock_transfers.created_by resolvable, create
// each user with the same 15-character id it had in the PocketBase snapshot.
// Passwords are new; hashes are never reused.
//
// Usage:
//   WORKER_URL=https://... IMPORT_TOKEN=... \
//     node scripts/provision-users.mjs --file temp/production-users.json
//
// File shape:
//   [{ "id": "8dcigk2brkp2x09", "email": "...", "password": "...",
//      "name": "...", "role": "admin", "assigned_shop": "" }]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const fileIndex = args.indexOf("--file");
const FILE =
  fileIndex >= 0
    ? args[fileIndex + 1]
    : process.env.ACCOUNTS_FILE;
if (!FILE) throw new Error("pass --file <accounts.json> or set ACCOUNTS_FILE");

const TARGET_URL = (process.env.WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const TOKEN = process.env.IMPORT_TOKEN ?? "local-import-token";
const ROLES = ["admin", "manager", "pos", "stock_entry"];

const raw = JSON.parse(readFileSync(resolve(FILE), "utf8"));
if (!Array.isArray(raw) || raw.length === 0) throw new Error("account file must be a non-empty array");

const accounts = raw.map((account, index) => {
  const where = `account ${index + 1}`;
  if (!account || typeof account !== "object") throw new Error(`${where}: not an object`);
  const id = typeof account.id === "string" ? account.id.trim() : "";
  const email = typeof account.email === "string" ? account.email.trim() : "";
  const password = typeof account.password === "string" ? account.password : "";
  const name = typeof account.name === "string" ? account.name.trim() : "";
  const role = typeof account.role === "string" ? account.role : "";
  const assignedShop =
    typeof account.assigned_shop === "string" ? account.assigned_shop.trim() : "";
  if (!/^[a-z0-9]{15}$/.test(id)) throw new Error(`${where}: id must be 15 lowercase alphanumerics`);
  if (!email || !password || !name) throw new Error(`${where}: email, password and name are required`);
  if (!ROLES.includes(role)) throw new Error(`${where}: invalid role ${JSON.stringify(role)}`);
  if (role === "pos" && !assignedShop) throw new Error(`${where}: pos needs assigned_shop`);
  return { id, email, password, name, role, assigned_shop: assignedShop };
});

const res = await fetch(`${TARGET_URL}/api/admin/seed-users`, {
  method: "POST",
  headers: {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ accounts }),
});
const text = await res.text();
let body;
try {
  body = text ? JSON.parse(text) : null;
} catch {
  body = text;
}
if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(body)}`);
console.log(
  JSON.stringify(
    {
      target: TARGET_URL,
      users: accounts.map((account) => ({
        id: account.id,
        email: account.email,
        role: account.role,
        assigned_shop: account.assigned_shop,
      })),
      result: body,
    },
    null,
    2,
  ),
);
