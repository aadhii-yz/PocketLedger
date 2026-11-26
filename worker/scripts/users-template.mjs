// Generate a production user-provisioning template from a PocketBase snapshot.
// It preserves ids and roles/shops, but leaves password empty so the owner can
// set fresh passwords without ever reusing the PocketBase hashes.
//
// Usage:
//   node scripts/users-template.mjs --db ../temp/testDB/data.db --out temp/prod-users.json

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const DB = resolve(arg("db", "../temp/testDB/data.db"));
const OUT = arg("out", null);

const db = new DatabaseSync(DB, { readOnly: true });
const rows = db
  .prepare("SELECT id, email, name, role, assigned_shop FROM users ORDER BY email")
  .all();
db.close();

const accounts = rows.map((row) => ({
  id: String(row.id),
  email: String(row.email),
  password: "",
  name: String(row.name),
  role: String(row.role),
  assigned_shop: String(row.assigned_shop ?? ""),
}));
const text = `${JSON.stringify(accounts, null, 2)}\n`;

if (OUT) {
  writeFileSync(resolve(OUT), text, { mode: 0o600 });
  console.log(`wrote ${accounts.length} users to ${resolve(OUT)} (passwords blank)`);
} else {
  process.stdout.write(text);
}
