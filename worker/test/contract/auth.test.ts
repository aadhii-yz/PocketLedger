import { describe, expect, it } from "vitest";
import accounts from "../../shared/test-accounts.json";
import {
  custom,
  expectMessage,
  golden,
  login,
  pick,
  rest,
  type AccountKey,
  type Session,
} from "./helpers";
import type { ErrorBody, UserRecord } from "./types";

const AUTH_FIELDS = [
  "id",
  "collectionId",
  "collectionName",
  "email",
  "name",
  "role",
  "assigned_shop",
  "verified",
  "created",
  "updated",
];

function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  const json = Buffer.from(payload.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString();
  return JSON.parse(json) as Record<string, unknown>;
}

describe("auth", () => {
  const sessions = {} as Record<AccountKey, Session>;

  it("logs in every role with the PocketBase record shape", async () => {
    for (const key of Object.keys(accounts) as AccountKey[]) {
      const session = await login(key);
      sessions[key] = session;
      expect(session.record.email).toBe(accounts[key].email);
      expect(session.record.role).toBe(accounts[key].role);
      expect(session.record.verified).toBe(true);
      expect(session.token).toMatch(/^eyJ/);
      await golden(`auth.login.${key}`, pick(session.record, AUTH_FIELDS));
    }
  });

  it("issues a JWT with exp and the users collection id", async () => {
    const session = sessions.admin ?? (await login("admin"));
    const payload = decodeJwt(session.token);
    expect(payload.collectionId).toBe("_pb_users_auth_");
    expect(payload.id).toBe(session.record.id);
    expect(typeof payload.exp).toBe("number");
    // PocketBase 0.39 default auth token duration is 5 days.
    const ttlSeconds = Number(payload.exp) - Math.floor(Date.now() / 1000);
    expect(ttlSeconds).toBeGreaterThan(4 * 24 * 60 * 60);
    expect(ttlSeconds).toBeLessThanOrEqual(5 * 24 * 60 * 60 + 60);
    await golden("auth.jwt.payload", { ...payload, exp: "<exp>", id: "<id>" });
  });

  it("rejects a wrong password", async () => {
    const res = await rest(null, "/collections/users/auth-with-password", {
      method: "POST",
      body: { identity: accounts.admin.email, password: "definitely-wrong" },
    });
    expectMessage(res, 400, "Failed to authenticate.");
    await golden("auth.wrong-password", res.body);
  });

  it("rejects an unknown identity with the same message", async () => {
    const res = await rest(null, "/collections/users/auth-with-password", {
      method: "POST",
      body: { identity: "nobody@pocketledger.test", password: "whatever-123" },
    });
    expectMessage(res, 400, "Failed to authenticate.");
  });

  it("rejects custom routes without a token", async () => {
    const res = await custom("", "/stats/dashboard");
    expectMessage(res, 401, "The request requires valid record authorization token.");
    await golden("auth.missing-token", res.body);
  });

  it("rejects custom routes with a malformed token", async () => {
    const res = await custom("not-a-jwt", "/stats/dashboard");
    expectMessage(res, 401, "The request requires valid record authorization token.");
  });

  it("honours the raw Authorization header shape the frontend sends", async () => {
    const session = await login("admin");
    const res = await fetch(`${process.env.PB_URL ?? "http://127.0.0.1:18090"}/api/custom/stats/dashboard`, {
      headers: { authorization: session.token },
    });
    expect(res.status).toBe(200);
  });

  it("rejects inactive or unknown users on collection routes", async () => {
    const session = await login("admin");
    const res = await rest<UserRecord>(
      session,
      "/collections/users/records/000000000000000",
    );
    expect(res.status).toBe(404);
  });
});

const ROLE_DENIED: { role: AccountKey; method: string; path: string; label: string }[] = [
  { role: "pos", method: "POST", path: "/stock/adjust", label: "pos stock adjust" },
  { role: "pos", method: "POST", path: "/stock/threshold", label: "pos stock threshold" },
  { role: "pos", method: "GET", path: "/stock/alerts", label: "pos stock alerts" },
  { role: "pos", method: "GET", path: "/stock/movements", label: "pos stock movements" },
  { role: "pos", method: "POST", path: "/stock/batches/create", label: "pos batch create" },
  { role: "pos", method: "GET", path: "/stock/batches", label: "pos batch list" },
  { role: "pos", method: "GET", path: "/stock/batches/next-number", label: "pos batch preview" },
  { role: "pos", method: "GET", path: "/vendors", label: "pos vendor list" },
  { role: "pos", method: "GET", path: "/transfers", label: "pos transfer list" },
  { role: "pos", method: "POST", path: "/transfers/create", label: "pos transfer create" },
  { role: "pos", method: "GET", path: "/users", label: "pos users" },
  { role: "pos", method: "GET", path: "/logs", label: "pos logs" },
  { role: "pos", method: "POST", path: "/locations", label: "pos location create" },
  { role: "pos", method: "POST", path: "/barcode/generate", label: "pos barcode generate" },
  { role: "pos", method: "POST", path: "/bills/delete/abc", label: "pos bill delete" },
  { role: "stock", method: "POST", path: "/bills/create", label: "stock bill create" },
  { role: "stock", method: "POST", path: "/bills/return", label: "stock bill return" },
  { role: "stock", method: "POST", path: "/bills/delete/abc", label: "stock bill delete" },
  { role: "stock", method: "GET", path: "/users", label: "stock users" },
  { role: "stock", method: "GET", path: "/logs", label: "stock logs" },
  { role: "stock", method: "POST", path: "/locations", label: "stock location create" },
  { role: "stock", method: "DELETE", path: "/vendors/abc", label: "stock vendor delete" },
  { role: "manager", method: "GET", path: "/logs", label: "manager logs" },
  { role: "manager", method: "DELETE", path: "/vendors/abc", label: "manager vendor delete" },
];

describe("role middleware", () => {
  it("returns 403 insufficient role for every denied route/role pair", async () => {
    const sessions = await Promise.all(
      (["admin", "manager", "pos", "stock"] as AccountKey[]).map(async (k) => [k, await login(k)] as const),
    );
    const byRole = Object.fromEntries(sessions) as Record<AccountKey, Session>;
    const observed: unknown[] = [];
    for (const row of ROLE_DENIED) {
      const res = await custom(byRole[row.role], row.path, {
        method: row.method,
        body: row.method === "POST" ? {} : undefined,
      });
      expectMessage(res, 403, "insufficient role");
      observed.push({ label: row.label, status: res.status, message: (res.body as ErrorBody).message });
    }
    await golden("auth.role-denied", observed);
  });

  it("allows roles on the routes they own", async () => {
    const admin = await login("admin");
    const manager = await login("manager");
    const pos = await login("pos");
    const stock = await login("stock");

    const checks = await Promise.all([
      custom(admin, "/logs"),
      custom(admin, "/users"),
      custom(manager, "/users"),
      custom(manager, "/stock/batches"),
      custom(stock, "/stock/batches"),
      custom(stock, "/vendors"),
      custom(stock, "/transfers"),
      custom(pos, "/stats/dashboard"),
      custom(pos, "/locations"),
      custom(pos, "/stock/alerts"),
    ]);
    expect(checks.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 403]);
  });
});
