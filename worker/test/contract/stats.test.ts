import { beforeAll, describe, expect, it } from "vitest";
import {
  createBill,
  custom,
  ensureCategory,
  ensureProduct,
  golden,
  login,
  setStock,
  shops,
  uid,
  type Session,
} from "./helpers";
import type { BillItemRecord, DashboardStats, ErrorBody, ProductRecord } from "./types";

interface BillResponse {
  bill_id: string;
  bill_number: string;
  grand_total: number;
}

interface ReturnResponse {
  return_id: string;
  refund_total: number;
}

describe("dashboard stats", () => {
  let admin: Session;
  let shopId: string;
  let secondShopId: string;
  let categoryId: string;

  async function dashboard(shop?: string): Promise<DashboardStats> {
    const path = shop ? `/stats/dashboard?shop_id=${shop}` : "/stats/dashboard";
    const res = await custom<DashboardStats>(admin, path);
    expect(res.status, res.text).toBe(200);
    return res.body;
  }

  beforeAll(async () => {
    admin = await login("admin");
    const s = await shops(admin);
    shopId = s.main.id;
    secondShopId = s.second.id;
    categoryId = (await ensureCategory(admin, "Contract Stats")).id;
  });

  it("returns all five fields for the aggregate and per-shop views", async () => {
    const aggregate = await dashboard();
    expect(aggregate).toMatchObject({
      today_revenue: expect.any(Number),
      week_revenue: expect.any(Number),
      month_revenue: expect.any(Number),
    });
    expect(Array.isArray(aggregate.top_products)).toBe(true);
    expect(Array.isArray(aggregate.payment_methods)).toBe(true);

    const perShop = await dashboard(shopId);
    expect(perShop).toMatchObject({
      today_revenue: expect.any(Number),
      week_revenue: expect.any(Number),
      month_revenue: expect.any(Number),
    });
    await golden("stats.shape", {
      aggregate_keys: Object.keys(aggregate).sort(),
      top_product_keys: aggregate.top_products[0]
        ? Object.keys(aggregate.top_products[0]).sort()
        : [],
      payment_keys: aggregate.payment_methods[0]
        ? Object.keys(aggregate.payment_methods[0]).sort()
        : [],
    });
  });

  it("adds a paid bill to today/week/month and top products", async () => {
    const product = await ensureProduct(admin, {
      sku: uid("CT-STATS-A"),
      name: "Stats Product A",
      category: categoryId,
      selling_price: 100,
    });
    await setStock(admin, product.id, shopId, 200);
    const before = await dashboard(shopId);

    const bill = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 100, unit_price: 100, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expect(bill.status).toBe(201);
    const created = bill.body as BillResponse;

    const after = await dashboard(shopId);
    expect(after.today_revenue - before.today_revenue).toBeCloseTo(10_000, 6);
    expect(after.week_revenue - before.week_revenue).toBeCloseTo(10_000, 6);
    expect(after.month_revenue - before.month_revenue).toBeCloseTo(10_000, 6);

    const top = after.top_products.find((p) => p.product_id === product.id);
    expect(top).toMatchObject({ product_name: "Stats Product A", total_qty: 100, total_rev: 10_000 });

    const cashBefore = before.payment_methods.find((p) => p.method === "cash") ?? {
      method: "cash",
      total: 0,
      count: 0,
    };
    const cashAfter = after.payment_methods.find((p) => p.method === "cash");
    expect(cashAfter?.total ?? 0).toBeCloseTo(cashBefore.total + 10_000, 6);
    expect(cashAfter?.count ?? 0).toBe(cashBefore.count + 1);

    await golden("stats.bill-added", {
      bill_number: created.bill_number,
      delta: 10_000,
      top: top ? { product_name: top.product_name, total_qty: top.total_qty, total_rev: top.total_rev } : null,
    });
    const cleanup = await custom(admin, `/bills/delete/${created.bill_id}`, { method: "POST" });
    expect(cleanup.status).toBe(200);
  });

  it("subtracts refunds in the period they occur", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STATS-RET",
      name: "Stats Product Return",
      category: categoryId,
      selling_price: 100,
    });
    await setStock(admin, product.id, shopId, 20);
    const bill = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 1, unit_price: 100, tax_rate: 0, discount_percent: 0 }],
      payment_method: "upi",
      payment_status: "paid",
    });
    expect(bill.status).toBe(201);
    const created = bill.body as BillResponse;
    const afterBill = await dashboard(shopId);

    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${created.bill_id}"`,
    });
    const returned = await custom<ReturnResponse>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: created.bill_id, items: [{ bill_item_id: items[0].id, quantity: 1 }] },
    });
    expect(returned.status).toBe(201);
    expect(returned.body.refund_total).toBeCloseTo(100, 6);

    const afterReturn = await dashboard(shopId);
    expect(afterReturn.today_revenue).toBeCloseTo(afterBill.today_revenue - 100, 6);
    expect(afterReturn.week_revenue).toBeCloseTo(afterBill.week_revenue - 100, 6);
    expect(afterReturn.month_revenue).toBeCloseTo(afterBill.month_revenue - 100, 6);

    const top = afterReturn.top_products.find((p) => p.product_id === product.id);
    if (top) {
      expect(top.total_qty).toBeCloseTo(0, 6);
      expect(top.total_rev).toBeCloseTo(0, 6);
    }
    const upi = afterReturn.payment_methods.find((p) => p.method === "upi");
    const upiBefore = afterBill.payment_methods.find((p) => p.method === "upi");
    expect(upi?.total ?? 0).toBeCloseTo((upiBefore?.total ?? 0) - 100, 6);
    await golden("stats.refund-subtracted", {
      refund_total: returned.body.refund_total,
      top_qty: top?.total_qty ?? null,
    });
  });

  it("scopes revenue and top products by shop_id", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STATS-SHOP",
      name: "Stats Shop Scoped",
      category: categoryId,
      selling_price: 50,
    });
    await setStock(admin, product.id, secondShopId, 10);
    const mainBefore = await dashboard(shopId);
    const secondBefore = await dashboard(secondShopId);
    const allBefore = await dashboard();

    const bill = await createBill(admin, {
      shop_id: secondShopId,
      items: [{ product_id: product.id, quantity: 2, unit_price: 50, tax_rate: 0, discount_percent: 0 }],
      payment_method: "card",
      payment_status: "paid",
    });
    expect(bill.status).toBe(201);

    const mainAfter = await dashboard(shopId);
    const secondAfter = await dashboard(secondShopId);
    const allAfter = await dashboard();
    expect(mainAfter.today_revenue).toBeCloseTo(mainBefore.today_revenue, 6);
    expect(secondAfter.today_revenue - secondBefore.today_revenue).toBeCloseTo(100, 6);
    expect(allAfter.today_revenue - allBefore.today_revenue).toBeCloseTo(100, 6);
    expect(secondAfter.top_products.some((p) => p.product_id === product.id)).toBe(true);
    expect(mainAfter.top_products.some((p) => p.product_id === product.id)).toBe(false);
  });

  it("keeps inactive products out of low-stock alerts and stats joins resolve", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STATS-INACT",
      name: "Stats Inactive",
      category: categoryId,
    });
    await setStock(admin, product.id, shopId, 1);
    const row = await admin.pb.collection("stock").getFullList({ filter: `product = "${product.id}"` });
    const stockId = row[0].id;
    await custom(admin, "/stock/threshold", {
      method: "POST",
      body: { stock_id: stockId, low_stock_threshold: 5 },
    });
    await admin.pb.collection("products").update<ProductRecord>(product.id, { is_active: false });
    const alerts = await custom<{ product_id: string }[]>(admin, `/stock/alerts?location_id=${shopId}`);
    expect(alerts.body.some((a) => a.product_id === product.id)).toBe(false);
    await admin.pb.collection("products").update<ProductRecord>(product.id, { is_active: true });
  });

  it("accepts an empty shop_id as the aggregate", async () => {
    const res = await custom<DashboardStats | ErrorBody>(admin, "/stats/dashboard?shop_id=");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("today_revenue");
  });
});
