import { expect } from "vitest";
import accounts from "../../shared/test-accounts.json";

export const BASE_URL = process.env.PHASE2_URL ?? "http://127.0.0.1:8787";
export const IMPORT_TOKEN = process.env.PHASE2_IMPORT_TOKEN ?? "local-import-token";
export type AccountKey = keyof typeof accounts;

export interface Session {
  key: AccountKey;
  token: string;
  record: {
    id: string;
    email: string;
    name: string;
    role: string;
    assigned_shop: string;
    verified: boolean;
  };
}

export interface Result<T = unknown> {
  status: number;
  body: T;
  text: string;
}

export async function login(key: AccountKey): Promise<Session> {
  const res = await fetch(`${BASE_URL}/api/collections/users/auth-with-password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity: accounts[key].email, password: accounts[key].password }),
  });
  const text = await res.text();
  const body = JSON.parse(text) as { token: string; record: Session["record"] };
  expect(res.status, text).toBe(200);
  return { key, token: body.token, record: body.record };
}

export async function custom<T = unknown>(
  session: Session | string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Result<T>> {
  const token = typeof session === "string" ? session : session.token;
  const res = await fetch(`${BASE_URL}/api/custom${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: token,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // keep text
  }
  return { status: res.status, body: body as T, text };
}

export async function binary(
  session: Session | string,
  path: string,
): Promise<{ status: number; contentType: string | null; bytes: Buffer }> {
  const token = typeof session === "string" ? session : session.token;
  const res = await fetch(`${BASE_URL}${path}`, { headers: { authorization: token } });
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    bytes: Buffer.from(await res.arrayBuffer()),
  };
}

export async function admin<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Result<T>> {
  const res = await fetch(`${BASE_URL}/api/admin${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${IMPORT_TOKEN}`,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // keep text
  }
  return { status: res.status, body: body as T, text };
}

function messageOf(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("message" in body)) return undefined;
  return typeof body.message === "string" ? body.message : undefined;
}

export function expectMessage(result: Result, status: number, message: string | RegExp): void {
  expect(result.status, result.text).toBe(status);
  const value = messageOf(result.body);
  if (message instanceof RegExp) expect(value).toMatch(message);
  else expect(value).toBe(message);
}

export async function locations(session: Session) {
  const res = await custom<
    { id: string; name: string; type: string; is_active: boolean }[]
  >(session, "/locations");
  expect(res.status, res.text).toBe(200);
  return res.body;
}

export interface ProductFixture {
  id: string;
  name: string;
  sku: string;
  barcode: string;
  is_active: number;
}

export async function products(): Promise<ProductFixture[]> {
  const res = await admin<ProductFixture[]>("/products");
  expect(res.status, res.text).toBe(200);
  return res.body;
}

export async function stockOf(product: string, location: string): Promise<number> {
  const res = await admin<{ quantity: number } | null>(
    `/stock?product=${product}&location=${location}`,
  );
  expect(res.status, res.text).toBe(200);
  return res.body ? Number(res.body.quantity) : 0;
}

export async function setStock(
  session: Session,
  product: string,
  location: string,
  target: number,
): Promise<void> {
  const current = await stockOf(product, location);
  const delta = target - current;
  if (delta === 0) return;
  const res = await custom(session, "/stock/adjust", {
    method: "POST",
    body: { product_id: product, location_id: location, quantity: delta, type: "adjustment" },
  });
  expect(res.status, res.text).toBe(200);
}

export async function targetStats(): Promise<{
  tables: Record<string, number>;
  sums: Record<string, number>;
  max_bill_number: string;
}> {
  const res = await admin("/stats");
  expect(res.status, res.text).toBe(200);
  return res.body as {
    tables: Record<string, number>;
    sums: Record<string, number>;
    max_bill_number: string;
  };
}

export async function billDetail(
  id: string,
): Promise<{ bill: Record<string, unknown>; items: Record<string, unknown>[] } | null> {
  const res = await admin(`/bills/${id}`);
  expect(res.status, res.text).toBe(200);
  return res.body as { bill: Record<string, unknown>; items: Record<string, unknown>[] } | null;
}
