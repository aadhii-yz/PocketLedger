import { beforeAll, describe, expect, it } from "vitest";
import {
  custom,
  ensureCategory,
  ensureProduct,
  expectMessage,
  golden,
  login,
  rest,
  setStock,
  shops,
  stockQty,
  stockRow,
  uid,
  type Session,
} from "./helpers";
import type {
  LowStockItem,
  ProductRecord,
  StockMovementRecord,
  StockMovementView,
  StockRecord,
} from "./types";

describe("stock", () => {
  let admin: Session;
  let stock: Session;
  let pos: Session;
  let warehouseId: string;
  let shopId: string;

  beforeAll(async () => {
    admin = await login("admin");
    stock = await login("stock");
    pos = await login("pos");
    const s = await shops(admin);
    warehouseId = s.warehouse.id;
    shopId = s.main.id;
    const cat = await ensureCategory(admin, "Contract Stock");
    await ensureProduct(admin, { sku: "CT-STK-BASE", name: "Stock Base", category: cat.id });
  });

  it("validates the adjust request body", async () => {
    const results = await Promise.all([
      custom(admin, "/stock/adjust", { method: "POST", body: {} }),
      custom(admin, "/stock/adjust", {
        method: "POST",
        body: { product_id: "x", location_id: warehouseId, quantity: 1, type: "sale" },
      }),
      custom(admin, "/stock/adjust", {
        method: "POST",
        body: { product_id: "x", location_id: warehouseId, quantity: 0, type: "adjustment" },
      }),
      custom(admin, "/stock/adjust", {
        method: "POST",
        body: { product_id: "x", location_id: warehouseId, quantity: -1, type: "purchase" },
      }),
    ]);
    expectMessage(results[0], 400, "product_id is required");
    expectMessage(results[1], 400, "type must be one of: purchase, adjustment");
    expectMessage(results[2], 400, "quantity must be a non-zero number");
    expectMessage(results[3], 400, "purchase quantity must be positive");
    await golden("stock.adjust.validation", results.map((r) => ({ status: r.status, body: r.body })));
  });

  it("creates a stock row on the first positive adjustment and logs a purchase", async () => {
    const product = await ensureProduct(admin, {
      sku: uid("CT-STK-CREATE"),
      name: "Stock Create",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    await setStock(admin, product.id, warehouseId, 0);
    const res = await custom(admin, "/stock/adjust", {
      method: "POST",
      body: {
        product_id: product.id,
        location_id: warehouseId,
        quantity: 10,
        type: "purchase",
        note: "initial",
      },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(await stockQty(admin, product.id, warehouseId)).toBe(10);

    const movements = await custom<StockMovementView[]>(
      admin,
      `/stock/movements?product_id=${product.id}`,
    );
    expect(movements.status).toBe(200);
    expect(movements.body[0]).toMatchObject({
      type: "purchase",
      quantity: 10,
      location: warehouseId,
      location_name: "Central Warehouse",
      note: "initial",
    });
    await golden("stock.adjust.create", { body: res.body, movement: movements.body[0] });
  });

  it("applies a negative adjustment and rejects going below zero", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STK-NEG",
      name: "Stock Negative",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    await setStock(admin, product.id, warehouseId, 5);
    const ok = await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: warehouseId, quantity: -3, type: "adjustment" },
    });
    expect(ok.status).toBe(200);
    expect(await stockQty(admin, product.id, warehouseId)).toBe(2);

    const denied = await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: warehouseId, quantity: -100, type: "adjustment" },
    });
    expectMessage(denied, 422, "adjustment would result in negative stock");
    expect(await stockQty(admin, product.id, warehouseId)).toBe(2);
    await golden("stock.adjust.negative-guard", denied.body);
  });

  it("rejects a negative adjustment against a missing stock row", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STK-MISSING",
      name: "Stock Missing Row",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    const res = await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: shopId, quantity: -1, type: "adjustment" },
    });
    expectMessage(res, 422, "cannot set negative stock for a new product");
    expect(await stockRow(admin, product.id, shopId)).toBeUndefined();
  });

  it("updates the threshold on a zero-quantity stock row", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STK-THRESH",
      name: "Stock Threshold",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    await setStock(admin, product.id, shopId, 4);
    await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: shopId, quantity: -4, type: "adjustment" },
    });
    const row = await stockRow(admin, product.id, shopId);
    expect(row?.quantity).toBe(0);

    const res = await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { stock_id: row?.id, low_stock_threshold: 3 },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    const updated = await admin.pb.collection("stock").getOne<StockRecord>(row?.id ?? "");
    expect(updated.low_stock_threshold).toBe(3);
  });

  it("validates threshold updates", async () => {
    const missing = await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { stock_id: "000000000000000", low_stock_threshold: 1 },
    });
    expectMessage(missing, 404, "stock record not found");

    const negative = await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { stock_id: "000000000000000", low_stock_threshold: -1 },
    });
    expectMessage(negative, 400, "threshold must be non-negative");

    const noId = await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { low_stock_threshold: 1 },
    });
    expectMessage(noId, 400, "stock_id is required");
  });

  it("lists low-stock alerts and excludes inactive products", async () => {
    const category = await ensureCategory(admin, "Contract Stock");
    const low = await ensureProduct(admin, {
      sku: "CT-STK-LOW",
      name: "Stock Low Alert",
      category: category.id,
    });
    await setStock(admin, low.id, shopId, 2);
    const row = await stockRow(admin, low.id, shopId);
    await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { stock_id: row?.id, low_stock_threshold: 5 },
    });

    const alerts = await custom<LowStockItem[]>(admin, `/stock/alerts?location_id=${shopId}`);
    expect(alerts.status).toBe(200);
    const item = alerts.body.find((a) => a.product_id === low.id);
    expect(item).toMatchObject({
      product_name: "Stock Low Alert",
      quantity: 2,
      low_stock_threshold: 5,
    });

    await admin.pb.collection("products").update<ProductRecord>(low.id, { is_active: false });
    const after = await custom<LowStockItem[]>(admin, `/stock/alerts?location_id=${shopId}`);
    expect(after.body.some((a) => a.product_id === low.id)).toBe(false);
    await admin.pb.collection("products").update<ProductRecord>(low.id, { is_active: true });
    await golden("stock.alerts.low", item);
  });

  it("returns movements newest-first with location names", async () => {
    const product = await ensureProduct(admin, {
      sku: uid("CT-STK-MOVE"),
      name: "Stock Movements",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    await setStock(admin, product.id, warehouseId, 1);
    await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: warehouseId, quantity: 2, type: "purchase", note: "second" },
    });
    await custom(admin, "/stock/adjust", {
      method: "POST",
      body: { product_id: product.id, location_id: shopId, quantity: 1, type: "adjustment", note: "third" },
    });

    const res = await custom<StockMovementView[]>(admin, `/stock/movements?product_id=${product.id}`);
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThanOrEqual(2);
    expect(res.body.some((m) => m.type === "adjustment" && m.location_name === "Main Shop")).toBe(true);
    expect(res.body.some((m) => m.type === "purchase" && m.note === "second")).toBe(true);
    for (let i = 1; i < res.body.length; i++) {
      expect(new Date(res.body[i - 1].created).getTime()).toBeGreaterThanOrEqual(
        new Date(res.body[i].created).getTime(),
      );
    }
    // Equal-millisecond movements have no promised relative order, so the
    // golden compares the set, not the array order.
    await golden(
      "stock.movements",
      res.body
        .map((m) => ({
          type: m.type,
          quantity: m.quantity,
          location_name: m.location_name,
          note: m.note,
        }))
        .sort((a, b) => `${a.type}:${a.note}`.localeCompare(`${b.type}:${b.note}`)),
    );
  });

  it("requires product_id for movements", async () => {
    const res = await custom(admin, "/stock/movements");
    expectMessage(res, 400, "product_id is required");
  });

  it("enforces direct stock update rules", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STK-RULE",
      name: "Stock Rule",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    await setStock(admin, product.id, warehouseId, 7);
    const row = await stockRow(admin, product.id, warehouseId);
    const denied = await rest(stock, `/collections/stock/records/${row?.id}`, {
      method: "PATCH",
      body: { low_stock_threshold: 4 },
    });
    expect(denied.status).toBe(404);
    expect(await stockQty(admin, product.id, warehouseId)).toBe(7);

    const manager = await login("manager");
    const allowed = await rest(manager, `/collections/stock/records/${row?.id}`, {
      method: "PATCH",
      body: { quantity: 7, low_stock_threshold: 4 },
    });
    expect(allowed.status).toBe(200);
    await golden("stock.rule.update", { denied: denied.body, allowed_status: allowed.status });
  });

  it("rejects direct movement creation by pos, allows stock_entry", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-STK-MOVRULE",
      name: "Movement Rule",
      category: (await ensureCategory(admin, "Contract Stock")).id,
    });
    const denied = await rest(pos, "/collections/stock_movements/records", {
      method: "POST",
      body: { product: product.id, type: "adjustment", quantity: 1, location: warehouseId },
    });
    expect(denied.status).toBe(400);
    const allowed = await rest<StockMovementRecord>(stock, "/collections/stock_movements/records", {
      method: "POST",
      body: { product: product.id, type: "adjustment", quantity: 1, location: warehouseId },
    });
    expect(allowed.status).toBe(200);
    await golden("stock.rule.movement-create", {
      denied: denied.body,
      allowed_keys: Object.keys(allowed.body ?? {}).sort(),
    });
  });
});
