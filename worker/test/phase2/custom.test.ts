import { beforeAll, describe, expect, it } from "vitest";
import {
  admin,
  billDetail,
  binary,
  custom,
  expectMessage,
  locations,
  login,
  products,
  setStock,
  stockOf,
  targetStats,
  type ProductFixture,
  type Result,
  type Session,
} from "./helpers";

interface BillResponse {
  bill_id: string;
  bill_number: string;
  grand_total: number;
}

interface ReturnResponse {
  return_id: string;
  bill_number: string;
  refund_total: number;
}

interface BatchResponse {
  batch_id: string;
  batch_number: string;
}

interface TransferResponse {
  transfer_id: string;
  transfer_number: string;
}

const run = Date.now().toString(36);

describe("custom routes", () => {
  let adminSession: Session;
  let manager: Session;
  let pos: Session;
  let stock: Session;
  let mainShop: { id: string };
  let warehouse: { id: string };
  let productA: ProductFixture;
  let freshA: ProductFixture;
  let freshB: ProductFixture;

  beforeAll(async () => {
    [adminSession, manager, pos, stock] = await Promise.all([
      login("admin"),
      login("manager"),
      login("pos"),
      login("stock"),
    ]);
    const allLocations = await locations(adminSession);
    mainShop = allLocations.find((l) => l.name === "Main Shop") as { id: string };
    warehouse = allLocations.find((l) => l.name === "Central Warehouse") as { id: string };
    expect(mainShop && warehouse).toBeTruthy();
    const allProducts = await products();
    productA = allProducts.find((p) => p.is_active === 1 && p.barcode) ?? allProducts[0];
    expect(productA).toBeTruthy();
    const create = async (suffix: string) => {
      const res = await admin<ProductFixture>("/products", {
        method: "POST",
        body: { name: `P2 ${suffix} ${run}`, sku: `P2-${suffix}-${run}` },
      });
      expect(res.status, res.text).toBe(201);
      return res.body;
    };
    freshA = await create("FRESH-A");
    freshB = await create("FRESH-B");
  });

  it("authenticates and enforces roles", async () => {
    expect(adminSession.record.role).toBe("admin");
    expect(pos.record.assigned_shop).toBe(mainShop.id);

    const wrong = await fetch(
      `${process.env.PHASE2_URL ?? "http://127.0.0.1:8787"}/api/collections/users/auth-with-password`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identity: "test-admin@pocketledger.test", password: "nope" }),
      },
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ message: "Failed to authenticate." });

    expectMessage(await custom("", "/stats/dashboard"), 401, /authorization token/);
    expectMessage(
      await custom(pos, "/stock/adjust", {
        method: "POST",
        body: { product_id: productA.id, location_id: warehouse.id, quantity: 1, type: "adjustment" },
      }),
      403,
      "insufficient role",
    );
    expectMessage(
      await custom(stock, "/bills/create", { method: "POST", body: {} }),
      403,
      "insufficient role",
    );
    expectMessage(await custom(manager, "/logs"), 403, "insufficient role");
    expectMessage(await custom(pos, "/users"), 403, "insufficient role");
  });

  it("enforces role middleware on every restricted route", async () => {
    const cases: { role: Session; method: string; path: string }[] = [
      { role: pos, method: "POST", path: "/stock/adjust" },
      { role: pos, method: "POST", path: "/stock/threshold" },
      { role: pos, method: "GET", path: "/stock/alerts" },
      { role: pos, method: "GET", path: "/stock/movements" },
      { role: pos, method: "POST", path: "/stock/batches/create" },
      { role: pos, method: "GET", path: "/stock/batches" },
      { role: pos, method: "GET", path: "/stock/batches/next-number" },
      { role: pos, method: "GET", path: "/vendors" },
      { role: pos, method: "POST", path: "/transfers/create" },
      { role: pos, method: "GET", path: "/transfers" },
      { role: pos, method: "GET", path: "/users" },
      { role: pos, method: "GET", path: "/logs" },
      { role: pos, method: "POST", path: "/locations" },
      { role: pos, method: "POST", path: "/barcode/generate" },
      { role: pos, method: "POST", path: "/bills/delete/x" },
      { role: stock, method: "POST", path: "/bills/create" },
      { role: stock, method: "POST", path: "/bills/return" },
      { role: stock, method: "GET", path: "/users" },
      { role: stock, method: "GET", path: "/logs" },
      { role: stock, method: "DELETE", path: "/vendors/x" },
      { role: manager, method: "GET", path: "/logs" },
      { role: manager, method: "DELETE", path: "/vendors/x" },
    ];
    for (const row of cases) {
      const res = await custom(row.role, row.path, {
        method: row.method,
        body: row.method === "POST" ? {} : undefined,
      });
      expectMessage(res, 403, "insufficient role");
    }
  });

  it("adjusts stock, guards negatives, and records movements", async () => {
    await setStock(adminSession, productA.id, warehouse.id, 0);
    const purchase = await custom(stock, "/stock/adjust", {
      method: "POST",
      body: {
        product_id: productA.id,
        location_id: warehouse.id,
        quantity: 10,
        type: "purchase",
        note: "phase2 purchase",
      },
    });
    expect(purchase.status, purchase.text).toBe(200);
    expect(purchase.body).toEqual({ status: "ok" });
    expect(await stockOf(productA.id, warehouse.id)).toBe(10);

    const movements = await custom<
      { type: string; quantity: number; note: string; location_name: string }[]
    >(adminSession, `/stock/movements?product_id=${productA.id}`);
    expect(movements.status).toBe(200);
    expect(movements.body[0]).toMatchObject({
      type: "purchase",
      quantity: 10,
      note: "phase2 purchase",
      location_name: "Central Warehouse",
    });

    const denied = await custom(stock, "/stock/adjust", {
      method: "POST",
      body: { product_id: productA.id, location_id: warehouse.id, quantity: -100, type: "adjustment" },
    });
    expectMessage(denied, 422, "adjustment would result in negative stock");
    expect(await stockOf(productA.id, warehouse.id)).toBe(10);

    expectMessage(
      await custom(stock, "/stock/adjust", {
        method: "POST",
        body: { product_id: productA.id, location_id: warehouse.id, quantity: 0, type: "adjustment" },
      }),
      400,
      "quantity must be a non-zero number",
    );
    expectMessage(
      await custom(stock, "/stock/adjust", {
        method: "POST",
        body: { product_id: productA.id, location_id: warehouse.id, quantity: -1, type: "purchase" },
      }),
      400,
      "purchase quantity must be positive",
    );
  });

  it("updates a threshold on a zero-quantity stock row", async () => {
    await setStock(adminSession, freshA.id, warehouse.id, 1);
    await setStock(adminSession, freshA.id, warehouse.id, 0);
    const row = await admin<{ id: string; quantity: number }>(
      `/stock?product=${freshA.id}&location=${warehouse.id}`,
    );
    expect(row.body?.quantity).toBe(0);
    const res = await custom(stock, "/stock/threshold", {
      method: "POST",
      body: { stock_id: row.body?.id, low_stock_threshold: 3 },
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    const after = await admin<{ low_stock_threshold: number }>(
      `/stock?product=${freshA.id}&location=${warehouse.id}`,
    );
    expect(after.body?.low_stock_threshold).toBe(3);
  });

  it("serialises alerts and validates movement queries", async () => {
    const alerts = await custom<{ product_id: string; quantity: number }[]>(
      adminSession,
      `/stock/alerts?location_id=${warehouse.id}`,
    );
    expect(alerts.status).toBe(200);
    expect(Array.isArray(alerts.body)).toBe(true);
    expectMessage(await custom(adminSession, "/stock/movements"), 400, "product_id is required");
  });

  it("creates batches, resolves labels and blocks referencing vendors", async () => {
    await setStock(adminSession, productA.id, warehouse.id, 5);
    const label = `P2-${run}-EXPLICIT`;
    const created = await custom<BatchResponse>(stock, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouse.id,
        batch_number: label,
        note: "phase2",
        items: [{ product_id: productA.id, quantity: 2 }],
      },
    });
    expect(created.status, created.text).toBe(201);
    expect(created.body.batch_number).toBe(label);
    expect(await stockOf(productA.id, warehouse.id)).toBe(7);

    const detail = await custom<{
      batch_number: string;
      location_name: string;
      item_count: number;
      total_quantity: number;
      items: { product_id: string; product_name: string; quantity: number }[];
    }>(stock, `/stock/batches/${created.body.batch_id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      batch_number: label,
      location_name: "Central Warehouse",
      item_count: 1,
      total_quantity: 2,
    });
    expect(detail.body.items[0]).toMatchObject({ product_id: productA.id, quantity: 2 });

    const duplicate = await custom(stock, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouse.id,
        batch_number: label,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    expectMessage(duplicate, 422, "batch_number: Value must be unique.");

    const preview = await custom<{ batch_number: string }>(stock, "/stock/batches/next-number");
    expect(preview.body.batch_number).toMatch(/^PUR-\d{4}-\d{2}-\d{2}-\d{3}$/);
    const auto = await custom<BatchResponse>(stock, "/stock/batches/create", {
      method: "POST",
      body: { location_id: warehouse.id, items: [{ product_id: productA.id, quantity: 1 }] },
    });
    expect(auto.body.batch_number).toBe(preview.body.batch_number);
    const listed = await custom<{ id: string; batch_number: string }[]>(
      stock,
      `/stock/batches?location_id=${warehouse.id}`,
    );
    expect(listed.body.some((b) => b.id === created.body.batch_id)).toBe(true);

    const vendor = await custom<{ id: string; name: string }>(stock, "/vendors", {
      method: "POST",
      body: { name: `P2 Vendor ${run}` },
    });
    expect(vendor.status).toBe(201);
    const first = await custom<BatchResponse>(stock, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouse.id,
        vendor_id: vendor.body.id,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    const second = await custom<BatchResponse>(stock, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouse.id,
        vendor_id: vendor.body.id,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    expect(first.status).toBe(201);
    expect(second.body.batch_number).toBe(`${first.body.batch_number}-2`);

    const vendors = await custom<{ id: string; name: string }[]>(stock, "/vendors");
    expect(vendors.body.some((v) => v.id === vendor.body.id)).toBe(true);
    expectMessage(
      await custom(stock, `/vendors/${vendor.body.id}`, { method: "DELETE" }),
      403,
      "insufficient role",
    );
    expectMessage(
      await custom(adminSession, `/vendors/${vendor.body.id}`, { method: "DELETE" }),
      422,
      /Cannot delete a vendor that has purchase batches/,
    );
  });

  it("computes bill totals and snapshots bill items", async () => {
    await setStock(adminSession, productA.id, mainShop.id, 100);
    const res = await custom<BillResponse>(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: productA.id,
            quantity: 2,
            unit_price: 100,
            tax_rate: 5,
            discount_percent: 10,
          },
        ],
        discount: 5,
        payment_method: "cash",
        payment_status: "paid",
        customer_name: "Phase 2",
      },
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body.bill_number).toMatch(/^INV-\d{4,}$/);
    expect(res.body.grand_total).toBeCloseTo(184, 8);
    expect(await stockOf(productA.id, mainShop.id)).toBe(98);

    const detail = await billDetail(res.body.bill_id);
    expect(detail?.bill).toMatchObject({
      shop: mainShop.id,
      subtotal: 200,
      tax_total: 9,
      discount: 25,
      grand_total: 184,
      payment_method: "cash",
      payment_status: "paid",
      created_by: adminSession.record.id,
    });
    expect(detail?.items).toHaveLength(1);
    expect(detail?.items[0]).toMatchObject({
      product_name: productA.name,
      quantity: 2,
      unit_price: 100,
      tax_rate: 5,
      discount_percent: 10,
      discount_amount: 20,
      line_total: 180,
    });
  });

  it("rolls back an oversell and reports the missing stock", async () => {
    await setStock(adminSession, freshB.id, mainShop.id, 1);
    const before = await targetStats();
    const res = await custom(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: freshB.id,
            quantity: 5,
            unit_price: 10,
            tax_rate: 0,
            discount_percent: 0,
          },
        ],
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expectMessage(res, 422, `insufficient stock for "${freshB.name}" at this shop`);
    expect(await stockOf(freshB.id, mainShop.id)).toBe(1);
    expect((await targetStats()).tables.bills).toBe(before.tables.bills);

    const res2 = await custom(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: freshA.id,
            quantity: 1,
            unit_price: 10,
            tax_rate: 0,
            discount_percent: 0,
          },
        ],
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expectMessage(res2, 422, `no stock record for "${freshA.name}" at this shop — add stock first`);
  });

  it("deletes a bill and restores stock", async () => {
    await setStock(adminSession, productA.id, mainShop.id, 20);
    const created = await custom<BillResponse>(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: productA.id,
            quantity: 2,
            unit_price: 10,
            tax_rate: 0,
            discount_percent: 0,
          },
        ],
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expect(created.status).toBe(201);
    expect(await stockOf(productA.id, mainShop.id)).toBe(18);
    const deleted = await custom(adminSession, `/bills/delete/${created.body.bill_id}`, {
      method: "POST",
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(deleted.body).toEqual({ status: "deleted" });
    expect(await stockOf(productA.id, mainShop.id)).toBe(20);
    expect(await billDetail(created.body.bill_id)).toBeNull();
  });

  it("returns a paid bill partially, caps quantity and blocks deleting returned bills", async () => {
    await setStock(adminSession, productA.id, mainShop.id, 20);
    const created = await custom<BillResponse>(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: productA.id,
            quantity: 2,
            unit_price: 100,
            tax_rate: 5,
            discount_percent: 10,
          },
        ],
        discount: 5,
        payment_method: "upi",
        payment_status: "paid",
      },
    });
    expect(created.status).toBe(201);
    const detail = await billDetail(created.body.bill_id);
    const itemId = String(detail?.items[0].id ?? "");
    const first = await custom<ReturnResponse>(adminSession, "/bills/return", {
      method: "POST",
      body: { bill_id: created.body.bill_id, note: "one", items: [{ bill_item_id: itemId, quantity: 1 }] },
    });
    expect(first.status, first.text).toBe(201);
    expect(first.body.refund_total).toBeCloseTo(92, 2);
    expect(await stockOf(productA.id, mainShop.id)).toBe(19);

    const second = await custom<ReturnResponse>(adminSession, "/bills/return", {
      method: "POST",
      body: { bill_id: created.body.bill_id, items: [{ bill_item_id: itemId, quantity: 1 }] },
    });
    expect(second.status).toBe(201);
    expect(second.body.refund_total).toBeCloseTo(92, 2);

    expectMessage(
      await custom(adminSession, "/bills/return", {
        method: "POST",
        body: { bill_id: created.body.bill_id, items: [{ bill_item_id: itemId, quantity: 1 }] },
      }),
      422,
      `only 0 unit(s) left to return for ${productA.name}`,
    );

    const beforeDelete = await stockOf(productA.id, mainShop.id);
    const del = await custom(adminSession, `/bills/delete/${created.body.bill_id}`, {
      method: "POST",
    });
    expectMessage(del, 422, /required reference in record .* \(bill_return_items collection\)/);
    expect(await stockOf(productA.id, mainShop.id)).toBe(beforeDelete);
    expect(await billDetail(created.body.bill_id)).not.toBeNull();
  });

  it("rejects returns on non-paid bills", async () => {
    const pending = await custom<BillResponse>(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          {
            product_id: productA.id,
            quantity: 1,
            unit_price: 10,
            tax_rate: 0,
            discount_percent: 0,
          },
        ],
        payment_method: "cash",
        payment_status: "pending",
      },
    });
    expect(pending.status).toBe(201);
    const detail = await billDetail(pending.body.bill_id);
    const itemId = String(detail?.items[0].id ?? "");
    expectMessage(
      await custom(adminSession, "/bills/return", {
        method: "POST",
        body: { bill_id: pending.body.bill_id, items: [{ bill_item_id: itemId, quantity: 1 }] },
      }),
      422,
      "only paid bills can be returned",
    );
  });

  it("allows pos cross-shop billing through the custom route but blocks the return", async () => {
    const shop = await custom<{ id: string }>(adminSession, "/locations", {
      method: "POST",
      body: { name: `P2 Shop ${run}`, type: "shop" },
    });
    expect(shop.status).toBe(201);
    await setStock(adminSession, productA.id, shop.body.id, 5);
    const bill = await custom<BillResponse>(pos, "/bills/create", {
      method: "POST",
      body: {
        shop_id: shop.body.id,
        items: [
          {
            product_id: productA.id,
            quantity: 1,
            unit_price: 10,
            tax_rate: 0,
            discount_percent: 0,
          },
        ],
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expect(bill.status, bill.text).toBe(201);
    const detail = await billDetail(bill.body.bill_id);
    const itemId = String(detail?.items[0].id ?? "");
    expectMessage(
      await custom(pos, "/bills/return", {
        method: "POST",
        body: { bill_id: bill.body.bill_id, items: [{ bill_item_id: itemId, quantity: 1 }] },
      }),
      403,
      "you can only return bills from your assigned shop",
    );
  });

  it("creates, completes, cancels and deletes transfers", async () => {
    const shop = await custom<{ id: string }>(adminSession, "/locations", {
      method: "POST",
      body: { name: `P2 Transfer Shop ${run}`, type: "shop" },
    });
    await setStock(adminSession, productA.id, warehouse.id, 20);
    await setStock(adminSession, productA.id, shop.body.id, 0);

    const created = await custom<TransferResponse>(stock, "/transfers/create", {
      method: "POST",
      body: {
        from_location: warehouse.id,
        to_location: shop.body.id,
        notes: "phase2",
        items: [{ product_id: productA.id, quantity: 2, note: "line" }],
      },
    });
    expect(created.status, created.text).toBe(201);
    expect(created.body.transfer_number).toMatch(/^TRF-\d{4,}$/);

    const detail = await custom<{
      status: string;
      from_location_name: string;
      to_location_name: string;
      items: { product_id: string; quantity: number; sku: string }[];
    }>(stock, `/transfers/${created.body.transfer_id}`);
    expect(detail.body).toMatchObject({
      status: "pending",
      from_location_name: "Central Warehouse",
      items: [{ product_id: productA.id, quantity: 2, sku: productA.sku }],
    });

    const completed = await custom(stock, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expect(completed.status, completed.text).toBe(200);
    expect(await stockOf(productA.id, warehouse.id)).toBe(18);
    expect(await stockOf(productA.id, shop.body.id)).toBe(2);

    const list = await custom<{ id: string; status: string; item_count: number }[]>(
      stock,
      "/transfers?status=completed",
    );
    expect(list.body.some((t) => t.id === created.body.transfer_id && t.item_count === 1)).toBe(true);

    const cancelled = await custom<TransferResponse>(stock, "/transfers/create", {
      method: "POST",
      body: {
        from_location: warehouse.id,
        to_location: shop.body.id,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    expect(
      (await custom(stock, `/transfers/${cancelled.body.transfer_id}/cancel`, { method: "POST" }))
        .status,
    ).toBe(200);

    expectMessage(
      await custom(stock, `/transfers/${cancelled.body.transfer_id}/delete`, { method: "POST" }),
      422,
      /still has 1 item\(s\) — cannot delete an intact transfer/,
    );

    const empty = await custom<TransferResponse>(stock, "/transfers/create", {
      method: "POST",
      body: {
        from_location: warehouse.id,
        to_location: shop.body.id,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    const rows = await admin<{ id: string }[]>(`/transfers/${empty.body.transfer_id}/items`);
    expect(rows.body).toHaveLength(1);
    expect((await admin(`/transfer-items/${rows.body[0].id}`, { method: "DELETE" })).status).toBe(200);
    const deleted = await custom(stock, `/transfers/${empty.body.transfer_id}/delete`, {
      method: "POST",
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(deleted.body).toEqual({ status: "deleted" });
  });

  it("rolls back a transfer completion when stock disappeared", async () => {
    const shop = await custom<{ id: string }>(adminSession, "/locations", {
      method: "POST",
      body: { name: `P2 Race Shop ${run}`, type: "shop" },
    });
    await setStock(adminSession, productA.id, warehouse.id, 2);
    await setStock(adminSession, productA.id, shop.body.id, 0);
    const created = await custom<TransferResponse>(stock, "/transfers/create", {
      method: "POST",
      body: {
        from_location: warehouse.id,
        to_location: shop.body.id,
        items: [{ product_id: productA.id, quantity: 2 }],
      },
    });
    expect(created.status).toBe(201);
    await setStock(adminSession, productA.id, warehouse.id, 0);
    const res = await custom(stock, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expectMessage(
      res,
      422,
      `insufficient stock for "${productA.name}" at source (available: 0.00, requested: 2.00)`,
    );
    expect(await stockOf(productA.id, shop.body.id)).toBe(0);
    const detail = await custom<{ status: string }>(stock, `/transfers/${created.body.transfer_id}`);
    expect(detail.body.status).toBe("pending");
  });

  it("nets refunds out of dashboard revenue", async () => {
    await setStock(adminSession, productA.id, mainShop.id, 10);
    const before = await custom<{ today_revenue: number }>(adminSession, "/stats/dashboard");
    const bill = await custom<BillResponse>(adminSession, "/bills/create", {
      method: "POST",
      body: {
        shop_id: mainShop.id,
        items: [
          { product_id: productA.id, quantity: 1, unit_price: 123, tax_rate: 0, discount_percent: 0 },
        ],
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expect(bill.status).toBe(201);
    const afterBill = await custom<{ today_revenue: number }>(adminSession, "/stats/dashboard");
    expect(afterBill.body.today_revenue - before.body.today_revenue).toBeCloseTo(123, 6);
    const detail = await billDetail(bill.body.bill_id);
    const itemId = String(detail?.items[0].id ?? "");
    const returned = await custom<ReturnResponse>(adminSession, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.body.bill_id, items: [{ bill_item_id: itemId, quantity: 1 }] },
    });
    expect(returned.status, returned.text).toBe(201);
    const afterReturn = await custom<{ today_revenue: number }>(adminSession, "/stats/dashboard");
    expect(afterReturn.body.today_revenue).toBeCloseTo(before.body.today_revenue, 6);
  });

  it("rejects transfers with insufficient source stock", async () => {
    await setStock(adminSession, productA.id, warehouse.id, 1);
    const res = await custom(stock, "/transfers/create", {
      method: "POST",
      body: {
        from_location: warehouse.id,
        to_location: mainShop.id,
        items: [{ product_id: productA.id, quantity: 999 }],
      },
    });
    expectMessage(
      res,
      422,
      `insufficient stock for "${productA.name}" at source (available: 1.00, requested: 999.00)`,
    );
  });

  it("manages locations and vendors", async () => {
    expectMessage(
      await custom(adminSession, "/locations", {
        method: "POST",
        body: { name: `P2 Warehouse ${run}`, type: "warehouse" },
      }),
      422,
      "only one warehouse is allowed",
    );
    const shop = await custom<{ id: string; name: string }>(adminSession, "/locations", {
      method: "POST",
      body: { name: `P2 Patch ${run}`, type: "shop", address: "one" },
    });
    expect(shop.status).toBe(201);
    const patched = await custom<{ name: string; address: string }>(
      adminSession,
      `/locations/${shop.body.id}`,
      { method: "PATCH", body: { name: `P2 Patched ${run}`, address: "two" } },
    );
    expect(patched.body).toMatchObject({ name: `P2 Patched ${run}`, address: "two" });
    expectMessage(
      await custom(adminSession, `/locations/${shop.body.id}`, {
        method: "PATCH",
        body: { type: "warehouse" },
      }),
      400,
      "changing location type is not allowed",
    );

    const vendor = await custom<{ id: string }>(stock, "/vendors", {
      method: "POST",
      body: { name: `P2 Delete Vendor ${run}` },
    });
    const updated = await custom<{ name: string }>(stock, `/vendors/${vendor.body.id}`, {
      method: "PATCH",
      body: { name: `P2 Delete Vendor ${run} Updated` },
    });
    expect(updated.body.name).toContain("Updated");
    expect(
      (await custom(adminSession, `/vendors/${vendor.body.id}`, { method: "DELETE" })).status,
    ).toBe(200);
  });

  it("lists users and writes system logs", async () => {
    const users = await custom<{ email: string; role: string; verified: boolean }[]>(
      manager,
      "/users",
    );
    expect(users.status).toBe(200);
    expect(users.body.some((u) => u.email === "test-admin@pocketledger.test")).toBe(true);
    expect(users.body.every((u) => u.verified)).toBe(true);

    const marker = `p2-log-${run}`;
    const created = await custom(pos, "/logs", {
      method: "POST",
      body: { level: "WARNING", message: marker, source: "billing", status_code: 418 },
    });
    expect(created.status, created.text).toBe(201);
    const logs = await custom<{ message: string; level: string; user_id: string }[]>(
      adminSession,
      "/logs",
    );
    expect(logs.body.find((l) => l.message === marker)).toMatchObject({
      level: "WARNING",
      user_id: pos.record.id,
    });
  });

  it("returns dashboard stats and low-stock data", async () => {
    const stats = await custom<{
      today_revenue: number;
      week_revenue: number;
      month_revenue: number;
      top_products: unknown[];
      payment_methods: unknown[];
    }>(adminSession, "/stats/dashboard");
    expect(stats.status).toBe(200);
    expect(typeof stats.body.today_revenue).toBe("number");
    expect(Array.isArray(stats.body.top_products)).toBe(true);
    expect(Array.isArray(stats.body.payment_methods)).toBe(true);
    const scoped = await custom<{ today_revenue: number }>(
      adminSession,
      `/stats/dashboard?shop_id=${mainShop.id}`,
    );
    expect(scoped.status).toBe(200);
    expect(typeof scoped.body.today_revenue).toBe("number");
  });

  it("serves barcode PNGs and generates missing barcodes", async () => {
    const png = await binary(adminSession, `/api/custom/barcode/${productA.id}`);
    expect(png.status).toBe(200);
    expect(png.contentType).toBe("image/png");
    expect(png.bytes.readUInt32BE(16)).toBe(300);
    expect(png.bytes.readUInt32BE(20)).toBe(80);

    const value = `P2-${run}`;
    const generated = await custom<{ barcode: string; product: string; png_url: string }>(
      stock,
      "/barcode/generate",
      { method: "POST", body: { product_id: freshA.id, value } },
    );
    expect(generated.status, generated.text).toBe(200);
    expect(generated.body).toMatchObject({
      barcode: value,
      product: freshA.id,
      png_url: `/api/custom/barcode/${freshA.id}`,
    });
    expectMessage(
      await custom(pos, "/barcode/generate", {
        method: "POST",
        body: { product_id: freshA.id },
      }),
      403,
      "insufficient role",
    );
  });

  it("serialises two bills for the last unit: exactly one succeeds", async () => {
    await setStock(adminSession, productA.id, mainShop.id, 1);
    const before = await targetStats();
    const body = {
      shop_id: mainShop.id,
      items: [
        { product_id: productA.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 },
      ],
      payment_method: "cash",
      payment_status: "paid",
    };
    const results: Result[] = await Promise.all([
      custom(adminSession, "/bills/create", { method: "POST", body }),
      custom(pos, "/bills/create", { method: "POST", body }),
    ]);
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 422]);
    expect(await stockOf(productA.id, mainShop.id)).toBe(0);
    const after = await targetStats();
    expect(after.tables.bills - before.tables.bills).toBe(1);
    expect(after.tables.stock_movements).toBeGreaterThan(before.tables.stock_movements);
    const denied = results.find((r) => r.status === 422);
    expect(denied).toBeTruthy();
    expectMessage(denied as Result, 422, `insufficient stock for "${productA.name}" at this shop`);
  });
});
