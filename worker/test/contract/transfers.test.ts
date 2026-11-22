import { beforeAll, describe, expect, it } from "vitest";
import {
  count,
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
  type Session,
} from "./helpers";
import type {
  ErrorBody,
  StockMovementRecord,
  TransferDetail,
  TransferSummary,
} from "./types";

interface CreateTransferResponse {
  transfer_id: string;
  transfer_number: string;
}

describe("transfers", () => {
  let admin: Session;
  let warehouseId: string;
  let shopId: string;
  let categoryId: string;

  async function product(sku: string, name: string): Promise<{ id: string; name: string }> {
    return ensureProduct(admin, { sku, name, category: categoryId, selling_price: 15 });
  }

  async function createTransfer(body: Record<string, unknown>) {
    return custom<CreateTransferResponse>(admin, "/transfers/create", { method: "POST", body });
  }

  beforeAll(async () => {
    admin = await login("admin");
    const s = await shops(admin);
    warehouseId = s.warehouse.id;
    shopId = s.second.id;
    categoryId = (await ensureCategory(admin, "Contract Transfers")).id;
  });

  it("validates the create request", async () => {
    const results = await Promise.all([
      createTransfer({}),
      createTransfer({ from_location: warehouseId, to_location: warehouseId, items: [] }),
      createTransfer({ from_location: warehouseId, to_location: shopId, items: [] }),
      createTransfer({
        from_location: warehouseId,
        to_location: shopId,
        items: [{ product_id: "x", quantity: 0 }],
      }),
    ]);
    expectMessage(results[0], 400, "from_location and to_location are required");
    expectMessage(results[1], 400, "from_location and to_location must be different");
    expectMessage(results[2], 400, "items cannot be empty");
    expectMessage(results[3], 400, "all item quantities must be positive");
    await golden("transfers.validation", results.map((r) => r.body));
  });

  it("creates a pending transfer and completes it at both ends", async () => {
    const p = await product("CT-TRF-A", "Transfer Product A");
    await setStock(admin, p.id, warehouseId, 10);
    await setStock(admin, p.id, shopId, 3);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      notes: "first transfer",
      batch_ids: [],
      items: [{ product_id: p.id, quantity: 2, note: "line note" }],
    });
    expect(created.status, created.text).toBe(201);
    expect(created.body.transfer_number).toMatch(/^TRF-\d{4,}$/);

    const detail = await custom<TransferDetail>(admin, `/transfers/${created.body.transfer_id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      transfer_number: created.body.transfer_number,
      from_location: warehouseId,
      from_location_name: "Central Warehouse",
      to_location: shopId,
      to_location_name: "Test Shop Two",
      status: "pending",
      notes: "first transfer",
      batch_ids: [],
      batch_numbers: [],
      created_by: admin.record.id,
    });
    expect(detail.body.items).toHaveLength(1);
    expect(detail.body.items[0]).toMatchObject({
      product_id: p.id,
      product_name: "Transfer Product A",
      sku: "CT-TRF-A",
      selling_price: 15,
      quantity: 2,
      note: "line note",
    });

    const listed = await custom<TransferSummary[]>(admin, "/transfers?status=pending");
    const row = listed.body.find((t) => t.id === created.body.transfer_id);
    expect(row).toMatchObject({ item_count: 1, from_location_name: "Central Warehouse" });
    const byFrom = await custom<TransferSummary[]>(admin, `/transfers?from_location=${warehouseId}`);
    expect(byFrom.body.some((t) => t.id === created.body.transfer_id)).toBe(true);
    const byTo = await custom<TransferSummary[]>(admin, `/transfers?to_location=${shopId}`);
    expect(byTo.body.some((t) => t.id === created.body.transfer_id)).toBe(true);

    const completed = await custom(admin, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expect(completed.status).toBe(200);
    expect(completed.body).toEqual({ status: "completed" });
    expect(await stockQty(admin, p.id, warehouseId)).toBe(8);
    expect(await stockQty(admin, p.id, shopId)).toBe(5);

    const movements = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `reference = "${created.body.transfer_number}"`,
    });
    expect(movements).toHaveLength(2);
    expect(movements.find((m) => m.type === "transfer_out")).toMatchObject({
      location: warehouseId,
      quantity: -2,
    });
    expect(movements.find((m) => m.type === "transfer_in")).toMatchObject({
      location: shopId,
      quantity: 2,
    });

    const again = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expectMessage(again, 422, "only pending transfers can be completed (current status: completed)");
    await golden("transfers.complete", {
      response: created.body,
      detail: {
        status: detail.body.status,
        from_name: detail.body.from_location_name,
        to_name: detail.body.to_location_name,
        items: detail.body.items.map((i) => ({
          product_name: i.product_name,
          sku: i.sku,
          selling_price: i.selling_price,
          quantity: i.quantity,
          note: i.note,
        })),
      },
      movement_types: movements.map((m) => m.type).sort(),
    });
  });

  it("creates the destination stock row when missing", async () => {
    const p = await product("CT-TRF-MISS", "Transfer Missing Destination");
    await setStock(admin, p.id, warehouseId, 4);
    await setStock(admin, p.id, shopId, 0);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: p.id, quantity: 1 }],
    });
    expect(created.status).toBe(201);
    const res = await custom(admin, `/transfers/${created.body.transfer_id}/complete`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await stockQty(admin, p.id, shopId)).toBe(1);
  });

  it("rejects insufficient or missing source stock at create time", async () => {
    const low = await product("CT-TRF-LOW", "Transfer Low Source");
    await setStock(admin, low.id, warehouseId, 1);
    const insufficient = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: low.id, quantity: 5 }],
    });
    expectMessage(
      insufficient,
      422,
      'insufficient stock for "Transfer Low Source" at source (available: 1.00, requested: 5.00)',
    );

    const missing = await product("CT-TRF-NOSRC", "Transfer No Source");
    const noRow = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: missing.id, quantity: 1 }],
    });
    expectMessage(
      noRow,
      422,
      'no stock record for "Transfer No Source" at source location — add stock first',
    );
    await golden("transfers.create-stock-errors", {
      insufficient: insufficient.body,
      missing: noRow.body,
    });
  });

  it("rolls back a completion when stock disappeared after create", async () => {
    const p = await product("CT-TRF-RACE", "Transfer Race");
    await setStock(admin, p.id, warehouseId, 3);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: p.id, quantity: 2 }],
    });
    expect(created.status).toBe(201);
    await setStock(admin, p.id, warehouseId, 0);

    const beforeDest = await stockQty(admin, p.id, shopId);
    const res = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expectMessage(
      res,
      422,
      'insufficient stock for "Transfer Race" at source (available: 0.00, requested: 2.00)',
    );
    expect(await stockQty(admin, p.id, warehouseId)).toBe(0);
    expect(await stockQty(admin, p.id, shopId)).toBe(beforeDest);
    const detail = await custom<TransferDetail>(admin, `/transfers/${created.body.transfer_id}`);
    expect(detail.body.status).toBe("pending");
  });

  it("cancels a pending transfer without moving stock", async () => {
    const p = await product("CT-TRF-CANCEL", "Transfer Cancel");
    await setStock(admin, p.id, warehouseId, 2);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: p.id, quantity: 1 }],
    });
    const res = await custom(admin, `/transfers/${created.body.transfer_id}/cancel`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "cancelled" });
    expect(await stockQty(admin, p.id, warehouseId)).toBe(2);

    const complete = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}/complete`, {
      method: "POST",
    });
    expectMessage(complete, 422, "only pending transfers can be completed (current status: cancelled)");
    const cancelAgain = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}/cancel`, {
      method: "POST",
    });
    expectMessage(cancelAgain, 422, "only pending transfers can be cancelled (current status: cancelled)");
  });

  it("refuses to delete a transfer that still has items", async () => {
    const p = await product("CT-TRF-DEL", "Transfer Delete");
    await setStock(admin, p.id, warehouseId, 2);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: p.id, quantity: 1 }],
    });
    const res = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}/delete`, {
      method: "POST",
    });
    expectMessage(
      res,
      422,
      `transfer ${created.body.transfer_number} still has 1 item(s) — cannot delete an intact transfer`,
    );
  });

  it("deletes an empty transfer after its items are removed", async () => {
    const p = await product("CT-TRF-EMPTY", "Transfer Empty");
    await setStock(admin, p.id, warehouseId, 2);
    const created = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      items: [{ product_id: p.id, quantity: 1 }],
    });
    const rows = await admin.pb.collection("stock_transfer_items").getFullList<{ id: string }>({
      filter: `transfer = "${created.body.transfer_id}"`,
    });
    expect(rows).toHaveLength(1);
    const delItem = await rest(admin, `/collections/stock_transfer_items/records/${rows[0].id}`, {
      method: "DELETE",
    });
    expect(delItem.status).toBe(204);

    const res = await custom(admin, `/transfers/${created.body.transfer_id}/delete`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "deleted" });
    const get = await custom<ErrorBody>(admin, `/transfers/${created.body.transfer_id}`);
    expectMessage(get, 404, "transfer not found");
  });

  it("validates referenced batches", async () => {
    const p = await product("CT-TRF-BATCH", "Transfer Batch Ref");
    await setStock(admin, p.id, warehouseId, 2);
    const res = await createTransfer({
      from_location: warehouseId,
      to_location: shopId,
      batch_ids: ["000000000000000"],
      items: [{ product_id: p.id, quantity: 1 }],
    });
    expectMessage(res, 422, "stock bill 000000000000000 not found");
  });

  it("404s an unknown transfer detail and 422s unknown mutations", async () => {
    const get = await custom<ErrorBody>(admin, "/transfers/000000000000000");
    expectMessage(get, 404, "transfer not found");
    for (const action of ["complete", "cancel", "delete"]) {
      const res = await custom<ErrorBody>(admin, `/transfers/000000000000000/${action}`, {
        method: "POST",
      });
      expect(res.status).toBe(422);
      expect((res.body as ErrorBody).message).toContain("transfer not found");
    }
  });

  it("filters lists by status and empty results", async () => {
    const cancelled = await custom<TransferSummary[]>(admin, "/transfers?status=cancelled");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.every((t) => t.status === "cancelled")).toBe(true);
    const bogus = await custom<TransferSummary[]>(admin, "/transfers?status=bogus");
    expect(bogus.body).toEqual([]);
    expect(await count(admin, "stock_transfers")).toBeGreaterThan(0);
  });
});
