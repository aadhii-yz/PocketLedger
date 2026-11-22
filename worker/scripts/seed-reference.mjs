// Create deterministic accounts and a second shop in the disposable reference
// database. Idempotent: updates the record when the email already exists.
//
// Requires a running PocketBase with the seeded superuser (see
// start-reference.sh). The Worker seed (WP-3.7) must create the same accounts
// with the same passwords so the contract suite can target either backend.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const ACCOUNTS = JSON.parse(readFileSync(`${here}../shared/test-accounts.json`, "utf8"));

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:18090";
const SUPER_EMAIL = process.env.SUPER_EMAIL ?? "super@pocketledger.test";
const SUPER_PASS = process.env.SUPER_PASS ?? "super-pass-123";

async function json(res) {
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const message = body && typeof body === "object" ? body.message : body;
    throw new Error(`${res.status} ${res.url}: ${message}`);
  }
  return body;
}

async function main() {
  const auth = await json(
    await fetch(`${BASE_URL}/api/collections/_superusers/auth-with-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identity: SUPER_EMAIL, password: SUPER_PASS }),
    }),
  );
  const headers = { authorization: auth.token, "content-type": "application/json" };

  const list = await json(
    await fetch(`${BASE_URL}/api/collections/locations/records?perPage=200`, { headers }),
  );
  let mainShop = list.items.find((l) => l.type === "shop" && l.name === "Main Shop");
  if (!mainShop) throw new Error("fixture is missing Main Shop");
  let secondShop = list.items.find((l) => l.type === "shop" && l.name === "Test Shop Two");
  if (!secondShop) {
    secondShop = await json(
      await fetch(`${BASE_URL}/api/collections/locations/records`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Test Shop Two", type: "shop", is_active: true }),
      }),
    );
  }

  const assigned = { pos: mainShop.id, pos2: secondShop.id };
  const users = await json(
    await fetch(`${BASE_URL}/api/collections/users/records?perPage=200`, { headers }),
  );

  const out = {};
  for (const [key, account] of Object.entries(ACCOUNTS)) {
    const payload = {
      email: account.email,
      password: account.password,
      passwordConfirm: account.password,
      name: account.name,
      role: account.role,
      assigned_shop: assigned[key] ?? "",
      verified: true,
    };
    const existing = users.items.find((u) => u.email === account.email);
    const record = existing
      ? await json(
          await fetch(`${BASE_URL}/api/collections/users/records/${existing.id}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify(payload),
          }),
        )
      : await json(
          await fetch(`${BASE_URL}/api/collections/users/records`, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
          }),
        );
    out[key] = { id: record.id, email: record.email, role: record.role, assigned_shop: record.assigned_shop };
  }

  console.log(JSON.stringify({ mainShop: mainShop.id, secondShop: secondShop.id, accounts: out }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
