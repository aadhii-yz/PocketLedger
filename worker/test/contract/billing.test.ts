import { beforeAll, describe, expect, it } from "vitest";
import {
  count,
  createBill,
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
  uid,
  type Session,
} from "./helpers";
import type {
  BillItemRecord,
  BillRecord,
  BillReturnItemRecord,
  BillReturnRecord,
  ErrorBody,
  ProductRecord,
  StockMovementRecord,
} from "./types";

interface BillCreateResponse {
  bill_id: string;
  bill_number: string;
  grand_total: number;
}

interface ReturnResponse {
  return_id: string;
  bill_number: string;
  refund_total: number;
}

describe("billing", () => {
  let admin: Session;
  let pos: Session;
  let pos2: Session;
  let categoryId: string;
  let shopId: string;
  let secondShopId: string;
  let productA: ProductRecord;
  let productB: ProductRecord;

  beforeAll(async () => {
    admin = await login("admin");
    pos = await login("pos");
    pos2 = await login("pos2");
    const s = await shops(admin);
    shopId = s.main.id;
    secondShopId = s.second.id;
    categoryId = (await ensureCategory(admin, "Contract Billing")).id;
    productA = await ensureProduct(admin, {
      sku: "CT-BILL-A",
      name: "Billing Product A",
      category: categoryId,
      selling_price: 100,
    });
    productB = await ensureProduct(admin, {
      sku: "CT-BILL-B",
      name: "Billing Product B",
      category: categoryId,
      selling_price: 50,
    });
    await setStock(admin, productA.id, shopId, 100);
    await setStock(admin, productB.id, shopId, 100);
  });

  it("validates the bill request before touching the database", async () => {
    const base = { shop_id: shopId, payment_method: "cash", payment_status: "paid" };
    const results = await Promise.all([
      createBill(admin, { ...base, items: [] }),
      createBill(admin, { ...base, items: [{ quantity: 1, unit_price: 1, tax_rate: 0, discount_percent: 0 }] }),
      createBill(admin, {
        ...base,
        items: [{ product_id: productA.id, quantity: 0, unit_price: 1, tax_rate: 0, discount_percent: 0 }],
      }),
      createBill(admin, {
        ...base,
        items: [{ product_id: productA.id, quantity: 1, unit_price: -1, tax_rate: 0, discount_percent: 0 }],
      }),
      createBill(admin, {
        ...base,
        items: [{ product_id: productA.id, quantity: 1, unit_price: 1, tax_rate: 0, discount_percent: 101 }],
      }),
    ]);
    expectMessage(results[0], 400, "cart is empty");
    expectMessage(results[1], 400, "each item requires a product_id");
    expectMessage(results[2], 400, "item quantity must be a positive number");
    expectMessage(results[3], 400, "item unit_price must be a non-negative number");
    expectMessage(results[4], 400, "item discount_percent must be between 0 and 100");
    await golden("billing.validation", results.map((r) => ({ status: r.status, body: r.body })));
  });

  it("computes line discounts, tax on discounted amounts, and the global discount", async () => {
    const beforeA = await stockQty(admin, productA.id, shopId);
    const beforeB = await stockQty(admin, productB.id, shopId);
    const res = await createBill(admin, {
      shop_id: shopId,
      customer_name: "Contract Customer",
      customer_phone: "9999999999",
      items: [
        { product_id: productA.id, quantity: 2, unit_price: 100, tax_rate: 5, discount_percent: 10 },
        { product_id: productB.id, quantity: 1, unit_price: 50, tax_rate: 12, discount_percent: 0 },
      ],
      discount: 5,
      payment_method: "cash",
      payment_status: "paid",
      notes: "totals",
    });
    expect(res.status, res.text).toBe(201);
    const created = res.body as BillCreateResponse;
    expect(created.bill_number).toMatch(/^INV-\d{4,}$/);
    expect(created.grand_total).toBeCloseTo(240, 10);
    expect(await stockQty(admin, productA.id, shopId)).toBe(beforeA - 2);
    expect(await stockQty(admin, productB.id, shopId)).toBe(beforeB - 1);

    const bill = await admin.pb.collection("bills").getOne<BillRecord>(created.bill_id);
    expect(bill).toMatchObject({
      bill_number: created.bill_number,
      shop: shopId,
      customer_name: "Contract Customer",
      customer_phone: "9999999999",
      payment_method: "cash",
      payment_status: "paid",
      notes: "totals",
      created_by: admin.record.id,
    });
    expect(bill.subtotal).toBeCloseTo(250);
    expect(bill.tax_total).toBeCloseTo(15);
    expect(bill.discount).toBeCloseTo(25);
    expect(bill.grand_total).toBeCloseTo(240);
    expect(bill.items).toEqual([
      { product_id: productA.id, quantity: 2, unit_price: 100, tax_rate: 5, discount_percent: 10 },
      { product_id: productB.id, quantity: 1, unit_price: 50, tax_rate: 12, discount_percent: 0 },
    ]);

    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${created.bill_id}"`,
      sort: "product_name",
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      product: productA.id,
      product_name: "Billing Product A",
      quantity: 2,
      unit_price: 100,
      tax_rate: 5,
      discount_percent: 10,
      discount_amount: 20,
      line_total: 180,
    });
    expect(items[1]).toMatchObject({ line_total: 50, discount_amount: 0 });

    const sales = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `reference = "${created.bill_number}" && type = "sale"`,
    });
    expect(sales).toHaveLength(2);
    expect(sales.map((m) => m.quantity).sort((a, b) => a - b)).toEqual([-2, -1]);

    await golden("billing.create", {
      response: created,
      bill: {
        bill_number: bill.bill_number,
        shop: bill.shop,
        subtotal: bill.subtotal,
        tax_total: bill.tax_total,
        discount: bill.discount,
        grand_total: bill.grand_total,
        payment_method: bill.payment_method,
        payment_status: bill.payment_status,
        items: bill.items,
      },
      items: items.map((i) => ({
        product_name: i.product_name,
        quantity: i.quantity,
        unit_price: i.unit_price,
        tax_rate: i.tax_rate,
        discount_percent: i.discount_percent,
        discount_amount: i.discount_amount,
        line_total: i.line_total,
      })),
    });
  });

  it("rolls back the whole bill on insufficient stock", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-BILL-OVERSELL",
      name: "Billing Oversell",
      category: categoryId,
    });
    await setStock(admin, product.id, shopId, 1);
    const billsBefore = await count(admin, "bills");
    const itemsBefore = await count(admin, "bill_items");
    const movementsBefore = await count(admin, "stock_movements");

    const res = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 5, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expectMessage(res, 422, 'insufficient stock for "Billing Oversell" at this shop');
    expect(await stockQty(admin, product.id, shopId)).toBe(1);
    expect(await count(admin, "bills")).toBe(billsBefore);
    expect(await count(admin, "bill_items")).toBe(itemsBefore);
    expect(await count(admin, "stock_movements")).toBe(movementsBefore);
    await golden("billing.oversell", res.body);
  });

  it("reports a missing stock record separately", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-BILL-NOSTOCK",
      name: "Billing No Stock",
      category: categoryId,
    });
    const res = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expectMessage(res, 422, 'no stock record for "Billing No Stock" at this shop — add stock first');
  });

  it("falls back to the pos user's assigned shop", async () => {
    const res = await createBill(pos, {
      items: [{ product_id: productA.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expect(res.status, res.text).toBe(201);
    const bill = await admin.pb.collection("bills").getOne<BillRecord>(
      (res.body as BillCreateResponse).bill_id,
    );
    expect(bill.shop).toBe(shopId);
  });

  it("lets pos create for another shop through the custom route (parity: the handler does not scope)", async () => {
    await setStock(admin, productA.id, secondShopId, 10);
    const res = await createBill(pos, {
      shop_id: secondShopId,
      items: [{ product_id: productA.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expect(res.status, res.text).toBe(201);
    const bill = await admin.pb.collection("bills").getOne<BillRecord>(
      (res.body as BillCreateResponse).bill_id,
    );
    expect(bill.shop).toBe(secondShopId);
    await golden("billing.pos-cross-shop.custom-route", {
      status: res.status,
      shop_was_second_shop: bill.shop === secondShopId,
    });
  });

  it("denies pos creating a bill for another shop through the collection rule", async () => {
    const res = await rest(pos, "/collections/bills/records", {
      method: "POST",
      body: {
        bill_number: uid("CT-POS-BILL"),
        shop: secondShopId,
        subtotal: 1,
        grand_total: 1,
        payment_method: "cash",
        payment_status: "paid",
      },
    });
    expect(res.status).toBe(400);
    expect((res.body as ErrorBody).message).toBe("Failed to create record.");
  });

  it("deletes a bill, restoring stock and removing sale movements", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-BILL-DELETE",
      name: "Billing Delete",
      category: categoryId,
    });
    await setStock(admin, product.id, shopId, 5);
    const created = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 2, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    expect(created.status).toBe(201);
    const bill = created.body as BillCreateResponse;
    expect(await stockQty(admin, product.id, shopId)).toBe(3);

    const res = await custom(admin, `/bills/delete/${bill.bill_id}`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "deleted" });
    expect(await stockQty(admin, product.id, shopId)).toBe(5);

    const get = await admin.pb.collection("bills").getOne<BillRecord>(bill.bill_id).catch((e) => e);
    expect(get?.status).toBe(404);
    expect(await count(admin, "bill_items", `bill = "${bill.bill_id}"`)).toBe(0);
    expect(
      await count(admin, "stock_movements", `reference = "${bill.bill_number}" && type = "sale"`),
    ).toBe(0);
    const reversal = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `reference = "${bill.bill_number}" && type = "adjustment"`,
    });
    expect(reversal).toHaveLength(1);
    expect(reversal[0]).toMatchObject({
      quantity: 2,
      note: `Bill deleted — ${bill.bill_number}`,
    });
    await golden("billing.delete", {
      status: res.body,
      reversal_note: reversal[0].note.replace(bill.bill_number, "<bill_number>"),
    });
  });

  it("records what deleting a bill that has returns does", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-BILL-DELRET",
      name: "Billing Delete Returned",
      category: categoryId,
    });
    await setStock(admin, product.id, shopId, 10);
    const created = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 2, unit_price: 100, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    const bill = created.body as BillCreateResponse;
    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${bill.bill_id}"`,
    });
    const returned = await custom<ReturnResponse>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.bill_id, note: "partial", items: [{ bill_item_id: items[0].id, quantity: 1 }] },
    });
    expect(returned.status).toBe(201);
    expect(await stockQty(admin, product.id, shopId)).toBe(9);

    const del = await custom<ErrorBody>(admin, `/bills/delete/${bill.bill_id}`, { method: "POST" });
    // Parity notes: DeleteBill restores stock first, then cannot delete the
    // bill_item because bill_return_items.bill_item is a required relation.
    // PocketBase rejects the delete, the transaction rolls back, and the bill
    // remains intact with its return history.
    expect(del.status).toBe(422);
    const deleteMessage = del.body.message ?? "";
    expect(deleteMessage).toMatch(
      /^failed to delete bill item for "Billing Delete Returned": the record cannot be deleted because it is part of a required reference in record [a-z0-9]{15} \(bill_return_items collection\)$/,
    );
    expect(await stockQty(admin, product.id, shopId)).toBe(9);
    expect(await count(admin, "bill_returns", `bill = "${bill.bill_id}"`)).toBe(1);
    expect(await count(admin, "bill_return_items", `bill = "${bill.bill_id}"`)).toBe(1);
    expect(await count(admin, "bill_items", `bill = "${bill.bill_id}"`)).toBe(1);
    const stillThere = await admin.pb.collection("bills").getOne<BillRecord>(bill.bill_id);
    expect(stillThere.bill_number).toBe(bill.bill_number);
    await golden("billing.delete-with-returns", {
      stock_after_sale: 8,
      stock_after_return: 9,
      stock_after_failed_delete: 9,
      status: del.status,
      message_shape: deleteMessage.replace(/record [a-z0-9]{15}/, "record <id>"),
      returns_intact: 1,
      return_items_intact: 1,
      bill_intact: true,
    });
  });

  it("returns a paid bill partially, caps quantities, and restores stock", async () => {
    const p1 = await ensureProduct(admin, {
      sku: "CT-BILL-RET1",
      name: "Billing Return One",
      category: categoryId,
    });
    const p2 = await ensureProduct(admin, {
      sku: "CT-BILL-RET2",
      name: "Billing Return Two",
      category: categoryId,
    });
    await setStock(admin, p1.id, shopId, 20);
    await setStock(admin, p2.id, shopId, 20);
    const created = await createBill(admin, {
      shop_id: shopId,
      items: [
        { product_id: p1.id, quantity: 2, unit_price: 100, tax_rate: 5, discount_percent: 10 },
        { product_id: p2.id, quantity: 1, unit_price: 50, tax_rate: 12, discount_percent: 0 },
      ],
      discount: 5,
      payment_method: "upi",
      payment_status: "paid",
    });
    expect(created.status).toBe(201);
    const bill = created.body as BillCreateResponse;
    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${bill.bill_id}"`,
      sort: "product_name",
    });
    const [line1, line2] = items;
    expect(await stockQty(admin, p1.id, shopId)).toBe(18);

    const first = await custom<ReturnResponse>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.bill_id, note: "one", items: [{ bill_item_id: line1.id, quantity: 1 }] },
    });
    expect(first.status, first.text).toBe(201);
    expect(first.body.bill_number).toBe(bill.bill_number);
    expect(first.body.refund_total).toBeCloseTo(92.57, 2);
    expect(await stockQty(admin, p1.id, shopId)).toBe(19);

    const header = await admin.pb.collection("bill_returns").getOne<BillReturnRecord>(first.body.return_id);
    expect(header).toMatchObject({
      bill: bill.bill_id,
      shop: shopId,
      payment_method: "upi",
      refund_total: 92.57,
      note: "one",
    });
    const returnItems = await admin.pb.collection("bill_return_items").getFullList<BillReturnItemRecord>({
      filter: `bill_return = "${first.body.return_id}"`,
    });
    expect(returnItems).toHaveLength(1);
    expect(returnItems[0]).toMatchObject({
      bill: bill.bill_id,
      bill_item: line1.id,
      product: p1.id,
      product_name: "Billing Return One",
      quantity: 1,
      unit_price: 100,
      tax_rate: 5,
      discount_percent: 10,
      discount_amount: 10,
      line_total: 90,
      tax_amount: 4.5,
      refund_amount: 92.57,
    });
    const returnMovement = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `reference = "${bill.bill_number}" && type = "return"`,
    });
    expect(returnMovement).toHaveLength(1);
    expect(returnMovement[0].quantity).toBe(1);

    const second = await custom<ReturnResponse>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.bill_id, note: "two", items: [{ bill_item_id: line1.id, quantity: 1 }] },
    });
    expect(second.status, second.text).toBe(201);
    expect(second.body.refund_total).toBeCloseTo(92.57, 2);
    expect(await stockQty(admin, p1.id, shopId)).toBe(20);

    const over = await custom<ErrorBody>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.bill_id, items: [{ bill_item_id: line1.id, quantity: 1 }] },
    });
    expectMessage(over, 422, "only 0 unit(s) left to return for Billing Return One");

    const lineTwo = await custom<ReturnResponse>(admin, "/bills/return", {
      method: "POST",
      body: { bill_id: bill.bill_id, items: [{ bill_item_id: line2.id, quantity: 1 }] },
    });
    expect(lineTwo.status, lineTwo.text).toBe(201);
    expect(lineTwo.body.refund_total).toBeCloseTo(54.86, 2);
    await golden("billing.return", {
      first: { refund_total: first.body.refund_total, header: { ...header, bill: "<id>" } },
      return_item: {
        quantity: returnItems[0].quantity,
        discount_amount: returnItems[0].discount_amount,
        line_total: returnItems[0].line_total,
        tax_amount: returnItems[0].tax_amount,
        refund_amount: returnItems[0].refund_amount,
      },
      over_return: over.body,
    });
  });

  it("rejects returns on non-paid bills and duplicate/unrelated lines", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-BILL-UNPAID",
      name: "Billing Unpaid",
      category: categoryId,
    });
    await setStock(admin, product.id, shopId, 10);
    const pending = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "pending",
    });
    expect(pending.status).toBe(201);
    const pendingItems = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${(pending.body as BillCreateResponse).bill_id}"`,
    });
    const notPaid = await custom<ErrorBody>(admin, "/bills/return", {
      method: "POST",
      body: {
        bill_id: (pending.body as BillCreateResponse).bill_id,
        items: [{ bill_item_id: pendingItems[0].id, quantity: 1 }],
      },
    });
    expectMessage(notPaid, 422, "only paid bills can be returned");

    const paid = await createBill(admin, {
      shop_id: shopId,
      items: [{ product_id: product.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    const paidItems = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${(paid.body as BillCreateResponse).bill_id}"`,
    });
    const duplicate = await custom<ErrorBody>(admin, "/bills/return", {
      method: "POST",
      body: {
        bill_id: (paid.body as BillCreateResponse).bill_id,
        items: [
          { bill_item_id: paidItems[0].id, quantity: 1 },
          { bill_item_id: paidItems[0].id, quantity: 1 },
        ],
      },
    });
    expect(duplicate.status).toBe(422);
    expect((duplicate.body as ErrorBody).message).toBe(
      `bill item ${paidItems[0].id} listed more than once`,
    );

    const unrelated = await custom<ErrorBody>(admin, "/bills/return", {
      method: "POST",
      body: {
        bill_id: (paid.body as BillCreateResponse).bill_id,
        items: [{ bill_item_id: pendingItems[0].id, quantity: 1 }],
      },
    });
    expect(unrelated.status).toBe(422);
    expect((unrelated.body as ErrorBody).message).toBe(
      `bill item ${pendingItems[0].id} does not belong to this bill`,
    );
  });

  it("restricts pos returns to the assigned shop", async () => {
    const secondShopProduct = await ensureProduct(admin, {
      sku: "CT-BILL-POS2",
      name: "Billing Pos Other Shop",
      category: categoryId,
    });
    await setStock(admin, secondShopProduct.id, secondShopId, 10);
    const created = await createBill(pos2, {
      items: [
        {
          product_id: secondShopProduct.id,
          quantity: 1,
          unit_price: 10,
          tax_rate: 0,
          discount_percent: 0,
        },
      ],
      payment_method: "cash",
      payment_status: "paid",
    });
    expect(created.status).toBe(201);
    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${(created.body as BillCreateResponse).bill_id}"`,
    });
    const res = await custom<ErrorBody>(pos, "/bills/return", {
      method: "POST",
      body: {
        bill_id: (created.body as BillCreateResponse).bill_id,
        items: [{ bill_item_id: items[0].id, quantity: 1 }],
      },
    });
    expectMessage(res, 403, "you can only return bills from your assigned shop");
  });

  it("scopes bill collection visibility to created_by for pos", async () => {
    const own = await createBill(pos, {
      items: [{ product_id: productA.id, quantity: 1, unit_price: 10, tax_rate: 0, discount_percent: 0 }],
      payment_method: "cash",
      payment_status: "paid",
    });
    const ownId = (own.body as BillCreateResponse).bill_id;
    const posBills = await pos.pb.collection("bills").getFullList<BillRecord>({ sort: "-created" });
    expect(posBills.every((b) => b.created_by === pos.record.id)).toBe(true);
    expect(posBills.some((b) => b.id === ownId)).toBe(true);
    const pos2Bills = await pos2.pb.collection("bills").getFullList<BillRecord>();
    expect(pos2Bills.some((b) => b.id === ownId)).toBe(false);
  });

  it("404s deleting an unknown bill", async () => {
    const res = await custom<ErrorBody>(admin, "/bills/delete/000000000000000", { method: "POST" });
    expectMessage(res, 404, "bill not found");
  });
});
