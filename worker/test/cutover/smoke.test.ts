import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BASE_URL,
  binary,
  custom,
  loginAccount,
  pngSize,
  rest,
  TEST_ACCOUNTS,
  type AccountCredentials,
  type Session,
} from "../contract/helpers";
import type {
  BillRecord,
  PrintSettingsRecord,
  ProductRecord,
  StockRecord,
  UserRecord,
} from "../contract/types";

interface ListResponse<T> {
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
  items: T[];
}

interface Dashboard {
  today_revenue: number;
  week_revenue: number;
  month_revenue: number;
  top_products: unknown[];
  payment_methods: unknown[];
}

type SmokeKey = "admin" | "manager" | "pos" | "stock";

const accountSource: Record<string, AccountCredentials> = process.env.SMOKE_ACCOUNTS_FILE
  ? JSON.parse(readFileSync(resolve(process.env.SMOKE_ACCOUNTS_FILE), "utf8"))
  : TEST_ACCOUNTS;

// Read-only: this suite must be safe to run against a freshly imported
// production or staging fixture. It never creates, updates, or deletes data.
describe("cutover smoke", () => {
  let sessions: Record<SmokeKey, Session>;
  let product: ProductRecord;
  let settings: PrintSettingsRecord;

  beforeAll(async () => {
    const keys: SmokeKey[] = ["admin", "manager", "pos", "stock"];
    const entries = await Promise.all(
      keys.map(async (key) => {
        const account = accountSource[key];
        if (!account) throw new Error(`smoke accounts file is missing ${key}`);
        return [key, await loginAccount(account, key)] as const;
      }),
    );
    sessions = Object.fromEntries(entries) as Record<SmokeKey, Session>;

    const products = await rest<ListResponse<ProductRecord>>(
      sessions.admin,
      `/collections/products/records?perPage=500&filter=${encodeURIComponent(
        'is_active = true && barcode != ""',
      )}`,
    );
    expect(products.status, products.text).toBe(200);
    const found = products.body.items.find((item) => item.barcode);
    if (!found) throw new Error("fixture has no active product with a barcode");
    product = found;

    const printSettings = await rest<ListResponse<PrintSettingsRecord>>(
      sessions.admin,
      "/collections/print_settings/records?perPage=1",
    );
    expect(printSettings.status, printSettings.text).toBe(200);
    if (!printSettings.body.items[0]) throw new Error("fixture has no print_settings row");
    settings = printSettings.body.items[0];
  });

  it("serves the SPA deep link and keeps unknown API routes as JSON", async () => {
    const page = await fetch(`${BASE_URL}/billing/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");

    const missing = await fetch(`${BASE_URL}/api/does-not-exist`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  });

  it("rejects unauthenticated custom routes", async () => {
    const res = await custom("", "/locations");
    expect(res.status).toBe(401);
  });

  it("allows each seeded role to reach its own read routes", async () => {
    const adminUsers = await custom<UserRecord[]>(sessions.admin, "/users");
    expect(adminUsers.status, adminUsers.text).toBe(200);
    expect(Array.isArray(adminUsers.body)).toBe(true);

    const managerUsers = await custom<UserRecord[]>(sessions.manager, "/users");
    expect(managerUsers.status, managerUsers.text).toBe(200);
    expect(Array.isArray(managerUsers.body)).toBe(true);

    const posLocations = await custom<unknown[]>(sessions.pos, "/locations");
    expect(posLocations.status, posLocations.text).toBe(200);
    expect(Array.isArray(posLocations.body)).toBe(true);

    const stockAlerts = await custom<unknown[]>(sessions.stock, "/stock/alerts");
    expect(stockAlerts.status, stockAlerts.text).toBe(200);
    expect(Array.isArray(stockAlerts.body)).toBe(true);

    const stockMovements = await custom<unknown[]>(
      sessions.stock,
      `/stock/movements?product_id=${product.id}`,
    );
    expect(stockMovements.status, stockMovements.text).toBe(200);
    expect(Array.isArray(stockMovements.body)).toBe(true);

    const logs = await custom<unknown[]>(sessions.admin, "/logs");
    expect(logs.status, logs.text).toBe(200);
    expect(Array.isArray(logs.body)).toBe(true);
  });

  it("returns the dashboard and list payloads", async () => {
    const dashboard = await custom<Dashboard>(sessions.manager, "/stats/dashboard");
    expect(dashboard.status, dashboard.text).toBe(200);
    expect(dashboard.body.today_revenue).toEqual(expect.any(Number));
    expect(dashboard.body.week_revenue).toEqual(expect.any(Number));
    expect(dashboard.body.month_revenue).toEqual(expect.any(Number));
    expect(Array.isArray(dashboard.body.top_products)).toBe(true);
    expect(Array.isArray(dashboard.body.payment_methods)).toBe(true);

    const locations = await custom<unknown[]>(sessions.pos, "/locations");
    expect(locations.status, locations.text).toBe(200);
    expect(locations.body.length).toBeGreaterThan(0);

    const batches = await custom<unknown[]>(sessions.stock, "/stock/batches");
    expect(batches.status, batches.text).toBe(200);
    expect(Array.isArray(batches.body)).toBe(true);

    const nextBatch = await custom<{ batch_number: string }>(sessions.stock, "/stock/batches/next-number");
    expect(nextBatch.status, nextBatch.text).toBe(200);
    expect(nextBatch.body.batch_number).toEqual(expect.any(String));

    const transfers = await custom<unknown[]>(sessions.stock, "/transfers");
    expect(transfers.status, transfers.text).toBe(200);
    expect(Array.isArray(transfers.body)).toBe(true);

    const vendors = await custom<unknown[]>(sessions.stock, "/vendors");
    expect(vendors.status, vendors.text).toBe(200);
    expect(Array.isArray(vendors.body)).toBe(true);
  });

  it("reads the imported stock, bills and settings through the records API", async () => {
    const stock = await rest<ListResponse<StockRecord>>(
      sessions.admin,
      "/collections/stock/records?perPage=1",
    );
    expect(stock.status, stock.text).toBe(200);
    expect(stock.body.totalItems).toBeGreaterThan(0);

    const bills = await rest<ListResponse<BillRecord>>(
      sessions.admin,
      "/collections/bills/records?perPage=1&sort=-created",
    );
    expect(bills.status, bills.text).toBe(200);
    expect(bills.body.totalItems).toBeGreaterThan(0);
    expect(bills.body.items[0].bill_number).toEqual(expect.any(String));

    expect(settings.collectionId).toBeTruthy();
    expect(settings.collectionName).toBe("print_settings");
    expect(settings.shop_name).toEqual(expect.any(String));
    expect(typeof settings.show_customer_info).toBe("boolean");
  });

  it("serves the barcode PNG and the print logo", async () => {
    const barcode = await binary(sessions.admin, `/api/custom/barcode/${product.id}`);
    expect(barcode.status).toBe(200);
    expect(barcode.contentType).toBe("image/png");
    expect(pngSize(barcode.bytes)).toEqual({ width: 300, height: 80, signature: "PNG" });

    if (settings.logo) {
      const logo = await binary(
        null,
        `/api/files/${settings.collectionId}/${settings.id}/${settings.logo}`,
      );
      expect(logo.status).toBe(200);
      expect(logo.contentType).toContain("image/png");
      expect(logo.bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
    }
  });
});
