import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import PocketBase from "pocketbase";
import { expect } from "vitest";
import accounts from "../../shared/test-accounts.json";
import type {
  CategoryRecord,
  ErrorBody,
  LocationRecord,
  ProductRecord,
  StockRecord,
  UserRecord,
  VendorRecord,
} from "./types";
import { isErrorBody } from "./types";

export const BASE_URL = process.env.PB_URL ?? "http://127.0.0.1:18090";
export const TEST_ACCOUNTS = accounts;
export type AccountKey = keyof typeof accounts;

export interface Session {
  key: AccountKey;
  pb: PocketBase;
  token: string;
  record: UserRecord;
}

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

let runCounter = 0;
/** Unique but sortable-ish token for records created by a single test run. */
export function uid(prefix = "t"): string {
  runCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${runCounter.toString(36)}`;
}

/** 10-digit, digit-only barcode that is unique within a run. */
export function uniqueBarcode(): string {
  runCounter += 1;
  return `9${String(Date.now()).slice(-6)}${String(runCounter).padStart(3, "0")}`;
}

export interface AccountCredentials {
  email: string;
  password: string;
}

export async function loginAccount(
  account: AccountCredentials,
  key: AccountKey,
): Promise<Session> {
  const pb = new PocketBase(BASE_URL);
  pb.autoCancellation(false);
  const auth = await pb.collection("users").authWithPassword<UserRecord>(
    account.email,
    account.password,
  );
  return { key, pb, token: pb.authStore.token, record: auth.record };
}

export async function login(key: AccountKey): Promise<Session> {
  return loginAccount(accounts[key], key);
}

export async function loginAll(): Promise<Record<AccountKey, Session>> {
  const entries = await Promise.all(
    (Object.keys(accounts) as AccountKey[]).map(async (key) => [key, await login(key)] as const),
  );
  return Object.fromEntries(entries) as Record<AccountKey, Session>;
}

/** Raw /api/custom call with the PocketBase-style raw Authorization header. */
export async function custom<T = unknown>(
  session: Session | string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const token = typeof session === "string" ? session : session.token;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = token;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE_URL}/api/custom${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // keep text
  }
  return { status: res.status, body: body as T, text, headers: res.headers };
}

/** Raw PocketBase REST call, for asserting collection rules directly. */
export async function rest<T = unknown>(
  session: Session | string | null,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult<T>> {
  const token = session === null ? "" : typeof session === "string" ? session : session.token;
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (token) headers.authorization = token;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // keep text
  }
  return { status: res.status, body: body as T, text, headers: res.headers };
}

/** Binary GET, used by barcode/file assertions. */
export async function binary(
  session: Session | string | null,
  path: string,
): Promise<{ status: number; contentType: string | null; bytes: Buffer }> {
  const token = session === null ? "" : typeof session === "string" ? session : session.token;
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: token ? { authorization: token } : {},
  });
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    bytes: Buffer.from(await res.arrayBuffer()),
  };
}

export function errorBody(result: ApiResult<unknown>): ErrorBody {
  if (!isErrorBody(result.body)) throw new Error(`expected an error body, got: ${result.text}`);
  return result.body;
}

export function expectMessage(result: ApiResult, status: number, message: string | RegExp): void {
  expect(result.status, result.text).toBe(status);
  const body = errorBody(result);
  if (message instanceof RegExp) expect(body.message).toMatch(message);
  else expect(body.message).toBe(message);
}

export function expectPbError(result: ApiResult, status: number, message: string): void {
  expect(result.status, result.text).toBe(status);
  const body = errorBody(result);
  expect(body.status).toBe(status);
  expect(body.message).toBe(message);
}

export async function locations(session: Session): Promise<LocationRecord[]> {
  return session.pb.collection("locations").getFullList<LocationRecord>({ sort: "name" });
}

export async function locationByName(session: Session, name: string): Promise<LocationRecord> {
  const all = await locations(session);
  const found = all.find((l) => l.name === name);
  if (!found) throw new Error(`seeded location not found: ${name}`);
  return found;
}

/** The fixture's two seeded shops (Main Shop and Test Shop Two). */
export async function shops(
  session: Session,
): Promise<{ main: LocationRecord; second: LocationRecord; warehouse: LocationRecord }> {
  const all = await locations(session);
  const main = all.find((l) => l.name === "Main Shop");
  const second = all.find((l) => l.name === "Test Shop Two");
  const warehouse = all.find((l) => l.name === "Central Warehouse");
  if (!main || !second || !warehouse) {
    throw new Error("expected Main Shop, Test Shop Two and Central Warehouse to be seeded");
  }
  return { main, second, warehouse };
}

export async function ensureCategory(session: Session, name = "Contract Tests"): Promise<CategoryRecord> {
  const pb = session.pb;
  const existing = await pb
    .collection("categories")
    .getFullList<CategoryRecord>({ filter: `name = "${name}"` });
  if (existing.length > 0) return existing[0];
  return pb.collection("categories").create<CategoryRecord>({ name, description: "contract suite" });
}

export interface ProductSpec {
  sku: string;
  name: string;
  barcode?: string;
  category?: string;
  cost_price?: number;
  selling_price?: number;
  tax_rate?: number;
  details?: Record<string, string>;
  is_active?: boolean;
}

export async function ensureProduct(session: Session, spec: ProductSpec): Promise<ProductRecord> {
  const pb = session.pb;
  const existing = await pb
    .collection("products")
    .getFullList<ProductRecord>({ filter: `sku = "${spec.sku}"` });
  const payload = {
    sku: spec.sku,
    name: spec.name,
    barcode: spec.barcode ?? "",
    category: spec.category ?? "",
    cost_price: spec.cost_price ?? 10,
    selling_price: spec.selling_price ?? 20,
    tax_rate: spec.tax_rate ?? 0,
    details: spec.details ?? {},
    is_active: spec.is_active ?? true,
  };
  if (existing.length > 0) return pb.collection("products").update<ProductRecord>(existing[0].id, payload);
  return pb.collection("products").create<ProductRecord>(payload);
}

export async function ensureVendor(session: Session, name: string): Promise<VendorRecord> {
  const all = await custom<VendorRecord[]>(session, "/vendors");
  expect(all.status).toBe(200);
  const found = all.body.find((v) => v.name === name);
  if (found) return found;
  const created = await custom<VendorRecord>(session, "/vendors", {
    method: "POST",
    body: { name, phone: "", address: "", note: "" },
  });
  expect(created.status).toBe(201);
  return created.body;
}

export async function stockRow(
  session: Session,
  productId: string,
  locationId: string,
): Promise<StockRecord | undefined> {
  const rows = await session.pb.collection("stock").getFullList<StockRecord>({
    filter: `product = "${productId}" && location = "${locationId}"`,
  });
  return rows[0];
}

export async function stockQty(session: Session, productId: string, locationId: string): Promise<number> {
  const row = await stockRow(session, productId, locationId);
  return row ? Number(row.quantity) : 0;
}

/** Make a product's stock at a location exactly `target` (idempotent across reruns). */
export async function setStock(
  session: Session,
  productId: string,
  locationId: string,
  target: number,
  type: "purchase" | "adjustment" = "adjustment",
): Promise<void> {
  const current = await stockQty(session, productId, locationId);
  const delta = target - current;
  if (delta === 0) return;
  const res = await custom(session, "/stock/adjust", {
    method: "POST",
    body: { product_id: productId, location_id: locationId, quantity: delta, type, note: "contract setup" },
  });
  expect(res.status, res.text).toBe(200);
}

export async function createBill(session: Session, body: Record<string, unknown>): Promise<ApiResult> {
  return custom(session, "/bills/create", { method: "POST", body });
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Batch labels use the server's local time (Go time.Now), not UTC. */
export function todayLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export async function count(session: Session, collection: string, filter?: string): Promise<number> {
  const list = await session.pb.collection(collection).getList(1, 1, filter ? { filter } : {});
  return list.totalItems;
}

export function pngSize(bytes: Buffer): { width: number; height: number; signature: string } {
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    signature: bytes.subarray(1, 4).toString("ascii"),
  };
}

// ---------------------------------------------------------------------------
// Golden results
// ---------------------------------------------------------------------------

const ID_RE = /^[a-z0-9]{15}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function normalize(value: unknown): unknown {
  if (typeof value === "string") {
    if (ID_RE.test(value)) return "<id>";
    if (TS_RE.test(value)) return "<datetime>";
    if (JWT_RE.test(value)) return "<token>";
    if (/^INV-\d{4,}$/.test(value)) return "<bill_number>";
    if (/^TRF-\d{4,}$/.test(value)) return "<transfer_number>";
    if (/^PUR-\d{4}-\d{2}-\d{2}-\d{3,}$/.test(value)) return "<auto_batch>";
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, normalize(v)]),
    );
  }
  return value;
}

const goldenDir = join(dirname(fileURLToPath(import.meta.url)), "golden");

/**
 * Compare a normalised response with a committed golden file. Run the suite
 * with UPDATE_GOLDEN=1 once to create/refresh goldens from the Go reference.
 */
export async function golden(name: string, value: unknown): Promise<void> {
  const file = join(goldenDir, `${name}.json`);
  const normalized = normalize(value);
  if (process.env.UPDATE_GOLDEN === "1") {
    await mkdir(goldenDir, { recursive: true });
    await writeFile(file, `${JSON.stringify(normalized, null, 2)}\n`);
    return;
  }
  expect(existsSync(file), `missing golden ${name}; run npm run test:contract:update`).toBe(true);
  const expected: unknown = JSON.parse(await readFile(file, "utf8"));
  expect(normalized).toEqual(expected);
}

export function pick(value: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, value[k]]));
}
