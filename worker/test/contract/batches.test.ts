import { beforeAll, describe, expect, it } from "vitest";
import {
  custom,
  ensureCategory,
  ensureProduct,
  ensureVendor,
  expectMessage,
  golden,
  login,
  setStock,
  shops,
  stockQty,
  todayLocal,
  uid,
  type Session,
} from "./helpers";
import type {
  BatchDetail,
  BatchSummary,
  ErrorBody,
  StockMovementRecord,
} from "./types";

describe("purchase batches", () => {
  let admin: Session;
  let categoryId: string;
  let warehouseId: string;
  let productA: { id: string };
  let productB: { id: string };

  beforeAll(async () => {
    admin = await login("admin");
    const cat = await ensureCategory(admin, "Contract Batches");
    categoryId = cat.id;
    warehouseId = (await shops(admin)).warehouse.id;
    productA = await ensureProduct(admin, {
      sku: "CT-BATCH-A",
      name: "Batch Product A",
      category: categoryId,
    });
    productB = await ensureProduct(admin, {
      sku: "CT-BATCH-B",
      name: "Batch Product B",
      category: categoryId,
    });
  });

  it("validates the create request", async () => {
    const results = await Promise.all([
      custom(admin, "/stock/batches/create", { method: "POST", body: { items: [] } }),
      custom(admin, "/stock/batches/create", {
        method: "POST",
        body: { location_id: warehouseId, items: [] },
      }),
      custom(admin, "/stock/batches/create", {
        method: "POST",
        body: { location_id: warehouseId, items: [{ quantity: 1 }] },
      }),
      custom(admin, "/stock/batches/create", {
        method: "POST",
        body: { location_id: warehouseId, items: [{ product_id: productA.id, quantity: 0 }] },
      }),
      custom(admin, "/stock/batches/create", {
        method: "POST",
        body: {
          location_id: warehouseId,
          items: [
            { product_id: productA.id, quantity: 1 },
            { product_id: productA.id, quantity: 2 },
          ],
        },
      }),
    ]);
    expectMessage(results[0], 400, "location_id is required");
    expectMessage(results[1], 400, "items cannot be empty");
    expectMessage(results[2], 400, "each item must have a product_id");
    expectMessage(results[3], 400, "all item quantities must be positive");
    expectMessage(results[4], 400, "duplicate product in items");
    await golden("batches.validation", results.map((r) => r.body));
  });

  it("creates an explicit batch, updates stock and links purchase movements", async () => {
    const baseA = await stockQty(admin, productA.id, warehouseId);
    const baseB = await stockQty(admin, productB.id, warehouseId);
    const batchNumber = uid("CT-EXPLICIT");
    const res = await custom<{ batch_id: string; batch_number: string }>(
      admin,
      "/stock/batches/create",
      {
        method: "POST",
        body: {
          location_id: warehouseId,
          batch_number: batchNumber,
          note: "explicit",
          items: [
            { product_id: productA.id, quantity: 3 },
            { product_id: productB.id, quantity: 2 },
          ],
        },
      },
    );
    expect(res.status, res.text).toBe(201);
    expect(res.body.batch_number).toBe(batchNumber);
    expect(await stockQty(admin, productA.id, warehouseId)).toBe(baseA + 3);
    expect(await stockQty(admin, productB.id, warehouseId)).toBe(baseB + 2);

    const detail = await custom<BatchDetail>(admin, `/stock/batches/${res.body.batch_id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      batch_number: batchNumber,
      location: warehouseId,
      location_name: "Central Warehouse",
      note: "explicit",
      item_count: 2,
      total_quantity: 5,
    });
    expect(detail.body.items).toHaveLength(2);
    const itemNames = detail.body.items.map((i) => i.product_name).sort();
    expect(itemNames).toEqual(["Batch Product A", "Batch Product B"]);

    const movements = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `batch = "${res.body.batch_id}"`,
    });
    expect(movements).toHaveLength(2);
    for (const movement of movements) {
      expect(movement).toMatchObject({ type: "purchase", reference: batchNumber, note: "explicit" });
    }
    await golden("batches.explicit", {
      response: { batch_id: res.body.batch_id, batch_number: "<explicit_batch>" },
      detail: {
        ...detail.body,
        batch_number: "<explicit_batch>",
        items: detail.body.items
          .map((i) => ({
            ...i,
            product_id: "<product>",
            created: "<datetime>",
          }))
          .sort((a, b) => a.product_name.localeCompare(b.product_name)),
      },
    });
  });

  it("derives the vendor-date label and suffixes same-day collisions", async () => {
    const vendor = await ensureVendor(admin, uid("CT Vendor"));
    await setStock(admin, productA.id, warehouseId, 0);
    const first = await custom<{ batch_number: string }>(admin, "/stock/batches/create", {
      method: "POST",
      body: { location_id: warehouseId, vendor_id: vendor.id, items: [{ product_id: productA.id, quantity: 1 }] },
    });
    const second = await custom<{ batch_number: string }>(admin, "/stock/batches/create", {
      method: "POST",
      body: { location_id: warehouseId, vendor_id: vendor.id, items: [{ product_id: productA.id, quantity: 1 }] },
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const base = `${vendor.name} - ${todayLocal()}`;
    expect(first.body.batch_number).toBe(base);
    expect(second.body.batch_number).toBe(`${base}-2`);
    await golden("batches.vendor-label", {
      vendor_name_pattern: base.replace(vendor.name, "<vendor>"),
      suffix: second.body.batch_number.slice(base.length),
    });
  });

  it("auto-generates PUR-date-NNN and previews the same number", async () => {
    const preview = await custom<{ batch_number: string }>(admin, "/stock/batches/next-number");
    expect(preview.status).toBe(200);
    expect(preview.body.batch_number).toMatch(/^PUR-\d{4}-\d{2}-\d{2}-\d{3}$/);

    const created = await custom<{ batch_number: string; batch_id: string }>(
      admin,
      "/stock/batches/create",
      {
        method: "POST",
        body: { location_id: warehouseId, items: [{ product_id: productB.id, quantity: 1 }] },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.batch_number).toBe(preview.body.batch_number);
    await golden("batches.auto-label", {
      shape: created.body.batch_number.replace(/\d{4}-\d{2}-\d{2}-\d{3}$/, "<date-nnn>"),
    });
  });

  it("lists batches with vendor/location names and filters", async () => {
    const vendor = await ensureVendor(admin, uid("CT List Vendor"));
    const created = await custom<{ batch_id: string }>(admin, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouseId,
        vendor_id: vendor.id,
        items: [{ product_id: productA.id, quantity: 1 }],
      },
    });
    expect(created.status).toBe(201);

    const all = await custom<BatchSummary[]>(admin, "/stock/batches");
    expect(all.status).toBe(200);
    const row = all.body.find((b) => b.id === created.body.batch_id);
    expect(row).toMatchObject({
      vendor: vendor.id,
      vendor_name: vendor.name,
      location: warehouseId,
      location_name: "Central Warehouse",
      item_count: 1,
      total_quantity: 1,
    });

    const byVendor = await custom<BatchSummary[]>(admin, `/stock/batches?vendor_id=${vendor.id}`);
    expect(byVendor.body.map((b) => b.id)).toEqual([created.body.batch_id]);

    const wrongLocation = await custom<BatchSummary[]>(
      admin,
      `/stock/batches?location_id=000000000000000`,
    );
    expect(wrongLocation.body).toEqual([]);
    await golden("batches.list-row", {
      ...row,
      batch_number: "<vendor_label>",
      vendor: "<vendor>",
      vendor_name: "<vendor>",
      id: "<id>",
      created: "<datetime>",
    });
  });

  it("returns 404 for an unknown batch", async () => {
    const res = await custom<ErrorBody>(admin, "/stock/batches/000000000000000");
    expectMessage(res, 404, "batch not found");
  });

  it("blocks deleting a vendor that still has batches", async () => {
    const vendor = await ensureVendor(admin, uid("CT Delete Vendor"));
    const batch = await custom(admin, "/stock/batches/create", {
      method: "POST",
      body: {
        location_id: warehouseId,
        vendor_id: vendor.id,
        items: [{ product_id: productB.id, quantity: 1 }],
      },
    });
    expect(batch.status).toBe(201);

    const res = await custom<ErrorBody>(admin, `/vendors/${vendor.id}`, { method: "DELETE" });
    expectMessage(
      res,
      422,
      "Cannot delete a vendor that has purchase batches. Batches keep the vendor history.",
    );
    await golden("batches.vendor-delete-blocked", res.body);
  });

  it("allows pos to call no batch route (role middleware)", async () => {
    const pos = await login("pos");
    const res = await custom<ErrorBody>(pos, "/stock/batches/next-number");
    expectMessage(res, 403, "insufficient role");
  });

  it("keeps the unique batch number index", async () => {
    const number = uid("CT-UNIQUE");
    const first = await custom(admin, "/stock/batches/create", {
      method: "POST",
      body: { location_id: warehouseId, batch_number: number, items: [{ product_id: productA.id, quantity: 1 }] },
    });
    expect(first.status).toBe(201);
    const second = await custom(admin, "/stock/batches/create", {
      method: "POST",
      body: { location_id: warehouseId, batch_number: number, items: [{ product_id: productA.id, quantity: 1 }] },
    });
    expect(second.status).toBe(422);
    expect((second.body as ErrorBody).message).toBe("batch_number: Value must be unique.");
  });
});
