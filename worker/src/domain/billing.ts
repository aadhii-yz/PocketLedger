import { nextBillNumber } from "./numbering";
import {
  all,
  changes,
  fail,
  formatMoney,
  newId,
  one,
  text,
  writeLog,
  type CurrentUser,
} from "./util";

interface CartItem {
  product_id: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
  discount_percent: number;
}

function parseItems(input: unknown): CartItem[] {
  if (!Array.isArray(input)) return [];
  return input.map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    return {
      product_id: text(item.product_id),
      quantity: Number(item.quantity),
      unit_price: Number(item.unit_price),
      tax_rate: Number(item.tax_rate),
      discount_percent: Number(item.discount_percent),
    };
  });
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function g(value: number): string {
  return Number(value.toPrecision(6)).toString();
}

export function createBill(
  sql: SqlStorage,
  input: Record<string, unknown>,
  user: CurrentUser,
): { bill_id: string; bill_number: string; grand_total: number } {
  const items = parseItems(input.items);
  if (items.length === 0) fail(400, "cart is empty");
  for (const item of items) {
    if (!item.product_id) fail(400, "each item requires a product_id");
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      fail(400, "item quantity must be a positive number");
    }
    if (!Number.isFinite(item.unit_price) || item.unit_price < 0) {
      fail(400, "item unit_price must be a non-negative number");
    }
    if (
      !Number.isFinite(item.discount_percent) ||
      item.discount_percent < 0 ||
      item.discount_percent > 100
    ) {
      fail(400, "item discount_percent must be between 0 and 100");
    }
  }
  const shopId = text(input.shop_id) || user.assigned_shop;
  if (!shopId) fail(400, "shop_id is required (or assign a shop to this user account)");
  let globalDiscount = Number(input.discount);
  if (!Number.isFinite(globalDiscount) || globalDiscount < 0) globalDiscount = 0;

  const billNumber = nextBillNumber(sql);
  let subtotal = 0;
  let taxTotal = 0;
  let lineDiscountTotal = 0;
  for (const item of items) {
    const line = item.quantity * item.unit_price;
    subtotal += line;
    const lineDiscount = line * (item.discount_percent / 100);
    lineDiscountTotal += lineDiscount;
    taxTotal += (line - lineDiscount) * (item.tax_rate / 100);
  }
  const discount = lineDiscountTotal + globalDiscount;
  let grandTotal = subtotal + taxTotal - discount;
  if (grandTotal < 0) grandTotal = 0;

  const billId = newId();
  sql.exec(
    `INSERT INTO bills
       (id, bill_number, shop, customer_name, customer_phone, items, subtotal, tax_total,
        discount, grand_total, payment_method, payment_status, created_by, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    billId,
    billNumber,
    shopId,
    text(input.customer_name),
    text(input.customer_phone),
    JSON.stringify(items),
    subtotal,
    taxTotal,
    discount,
    grandTotal,
    text(input.payment_method),
    text(input.payment_status),
    user.id,
    text(input.notes),
  );

  for (const item of items) {
    const product = one<{ id: string; name: string }>(
      sql,
      "SELECT id, name FROM products WHERE id = ?",
      item.product_id,
    );
    if (!product) fail(422, `product ${item.product_id} not found`);
    const lineTotal = item.quantity * item.unit_price;
    const lineDiscount = lineTotal * (item.discount_percent / 100);
    sql.exec(
      `INSERT INTO bill_items
         (id, bill, product, product_name, quantity, unit_price, tax_rate,
          discount_percent, discount_amount, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      billId,
      product.id,
      product.name,
      item.quantity,
      item.unit_price,
      item.tax_rate,
      item.discount_percent,
      lineDiscount,
      lineTotal - lineDiscount,
    );

    sql.exec(
      `UPDATE stock SET quantity = quantity - ?
       WHERE product = ? AND location = ? AND quantity - ? >= 0`,
      item.quantity,
      product.id,
      shopId,
      item.quantity,
    );
    if (changes(sql) === 0) {
      const exists = one<{ c: number }>(
        sql,
        "SELECT COUNT(*) AS c FROM stock WHERE product = ? AND location = ?",
        product.id,
        shopId,
      );
      if (Number(exists?.c ?? 0) === 0) {
        fail(422, `no stock record for "${product.name}" at this shop — add stock first`);
      }
      fail(422, `insufficient stock for "${product.name}" at this shop`);
    }
    sql.exec(
      `INSERT INTO stock_movements
         (id, product, location, type, quantity, reference, note)
       VALUES (?, ?, ?, 'sale', ?, ?, ?)`,
      newId(),
      product.id,
      shopId,
      -item.quantity,
      billNumber,
      `Sale — ${billNumber} @ ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
    );
  }

  writeLog(sql, {
    message: `POST /api/custom/bills/create — ${billNumber} via ${text(input.payment_method)}`,
    status_code: 201,
    details: `Shop: ${shopId} | Grand Total: ${formatMoney(grandTotal)} | Customer: ${text(input.customer_name)} | Status: ${text(input.payment_status)}`,
    source: "billing",
    user_id: user.id,
  });
  return { bill_id: billId, bill_number: billNumber, grand_total: grandTotal };
}

export function deleteBill(sql: SqlStorage, id: string, user: CurrentUser): { status: "deleted" } {
  const bill = one<{ id: string; shop: string; bill_number: string }>(
    sql,
    "SELECT id, shop, bill_number FROM bills WHERE id = ?",
    id,
  );
  if (!bill) fail(404, "bill not found");
  const items = all<{
    id: string;
    product: string;
    product_name: string;
    quantity: number;
  }>(sql, "SELECT id, product, product_name, quantity FROM bill_items WHERE bill = ?", id);

  for (const item of items) {
    sql.exec(
      "UPDATE stock SET quantity = quantity + ? WHERE product = ? AND location = ?",
      item.quantity,
      item.product,
      bill.shop,
    );
    if (changes(sql) === 0) {
      sql.exec(
        "INSERT INTO stock (id, product, location, quantity) VALUES (?, ?, ?, ?)",
        newId(),
        item.product,
        bill.shop,
        item.quantity,
      );
    }
    sql.exec(
      `INSERT INTO stock_movements (id, product, location, type, quantity, reference, note)
       VALUES (?, ?, ?, 'adjustment', ?, ?, ?)`,
      newId(),
      item.product,
      bill.shop,
      item.quantity,
      bill.bill_number,
      `Bill deleted — ${bill.bill_number}`,
    );
    const returnRef = one<{ id: string }>(
      sql,
      "SELECT id FROM bill_return_items WHERE bill_item = ? LIMIT 1",
      item.id,
    );
    if (returnRef) {
      fail(
        422,
        `failed to delete bill item for "${item.product_name}": the record cannot be deleted because it is part of a required reference in record ${returnRef.id} (bill_return_items collection)`,
      );
    }
    sql.exec("DELETE FROM bill_items WHERE id = ?", item.id);
  }
  sql.exec("DELETE FROM stock_movements WHERE reference = ? AND type = 'sale'", bill.bill_number);
  sql.exec("DELETE FROM bills WHERE id = ?", id);
  writeLog(sql, {
    message: `POST /api/custom/bills/delete — ${bill.bill_number} deleted by ${user.id}`,
    status_code: 200,
    source: "billing",
    user_id: user.id,
  });
  return { status: "deleted" };
}

export function returnBill(
  sql: SqlStorage,
  input: Record<string, unknown>,
  user: CurrentUser,
): { return_id: string; bill_number: string; refund_total: number } {
  const billId = text(input.bill_id);
  const requested = Array.isArray(input.items) ? input.items : [];
  if (!billId) fail(400, "bill_id is required");
  if (requested.length === 0) fail(400, "select at least one item to return");
  const linesInput = requested.map((raw) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const billItemId = text(item.bill_item_id);
    const quantity = Number(item.quantity);
    if (!billItemId) fail(400, "each item requires a bill_item_id");
    if (!Number.isFinite(quantity) || quantity <= 0) {
      fail(400, "return quantity must be a positive number");
    }
    return { bill_item_id: billItemId, quantity };
  });

  const bill = one<{
    id: string;
    shop: string;
    bill_number: string;
    payment_status: string;
    payment_method: string;
    subtotal: number;
    tax_total: number;
    grand_total: number;
  }>(sql, "SELECT * FROM bills WHERE id = ?", billId);
  if (!bill) fail(404, "bill not found");
  if (user.role === "pos" && bill.shop !== user.assigned_shop) {
    fail(403, "you can only return bills from your assigned shop");
  }
  if (bill.payment_status !== "paid") fail(422, "only paid bills can be returned");

  const billItems = all<{
    id: string;
    product: string;
    product_name: string;
    quantity: number;
    unit_price: number;
    tax_rate: number;
    discount_percent: number;
    discount_amount: number;
    line_total: number;
  }>(sql, "SELECT * FROM bill_items WHERE bill = ?", billId);
  const byId = new Map(billItems.map((item) => [item.id, item]));
  let lineDiscountTotal = 0;
  for (const item of billItems) lineDiscountTotal += Number(item.discount_amount);

  const seen = new Set<string>();
  interface ReturnLine {
    item: (typeof billItems)[number];
    quantity: number;
    lineTotal: number;
    taxAmount: number;
  }
  const lines: ReturnLine[] = [];
  for (const request of linesInput) {
    if (seen.has(request.bill_item_id)) {
      fail(422, `bill item ${request.bill_item_id} listed more than once`);
    }
    seen.add(request.bill_item_id);
    const item = byId.get(request.bill_item_id);
    if (!item) fail(422, `bill item ${request.bill_item_id} does not belong to this bill`);
    const already = one<{ total: number }>(
      sql,
      "SELECT COALESCE(SUM(quantity), 0) AS total FROM bill_return_items WHERE bill_item = ?",
      request.bill_item_id,
    );
    const originalQty = Number(item.quantity);
    const remaining = originalQty - Number(already?.total ?? 0);
    if (request.quantity > remaining + 0.000001) {
      fail(422, `only ${g(remaining)} unit(s) left to return for ${item.product_name}`);
    }
    const lineTotal = Number(item.line_total);
    lines.push({
      item,
      quantity: request.quantity,
      lineTotal,
      taxAmount: (lineTotal * Number(item.tax_rate)) / 100,
    });
  }

  const grossOfBill = Number(bill.subtotal) + Number(bill.tax_total) - lineDiscountTotal;
  let ratio = 1;
  if (grossOfBill > 0) {
    ratio = Number(bill.grand_total) / grossOfBill;
    if (ratio < 0) ratio = 0;
    if (ratio > 1) ratio = 1;
  }

  const productQty = new Map<string, number>();
  const productOrder: string[] = [];
  for (const line of lines) {
    const productId = line.item.product;
    if (!productQty.has(productId)) productOrder.push(productId);
    productQty.set(productId, (productQty.get(productId) ?? 0) + line.quantity);
  }
  for (const productId of productOrder) {
    const quantity = productQty.get(productId) ?? 0;
    sql.exec(
      "UPDATE stock SET quantity = quantity + ? WHERE product = ? AND location = ?",
      quantity,
      productId,
      bill.shop,
    );
    if (changes(sql) === 0) {
      sql.exec(
        "INSERT INTO stock (id, product, location, quantity) VALUES (?, ?, ?, ?)",
        newId(),
        productId,
        bill.shop,
        quantity,
      );
    }
    sql.exec(
      `INSERT INTO stock_movements (id, product, location, type, quantity, reference, note)
       VALUES (?, ?, ?, 'return', ?, ?, ?)`,
      newId(),
      productId,
      bill.shop,
      quantity,
      bill.bill_number,
      `Return — ${bill.bill_number}`,
    );
  }

  let refundTotal = 0;
  const refunds = lines.map((line) => {
    const fraction = line.quantity / Number(line.item.quantity);
    const lineGross = (line.lineTotal + line.taxAmount) * fraction;
    const refund = round2(lineGross * ratio);
    refundTotal += refund;
    return {
      line,
      discount: round2(Number(line.item.discount_amount) * fraction),
      lineTotal: round2(line.lineTotal * fraction),
      taxAmount: round2(line.taxAmount * fraction),
      refund,
    };
  });
  refundTotal = round2(refundTotal);

  const returnId = newId();
  sql.exec(
    `INSERT INTO bill_returns (id, bill, shop, payment_method, refund_total, created_by, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    returnId,
    billId,
    bill.shop,
    bill.payment_method,
    refundTotal,
    user.id,
    text(input.note),
  );
  for (const refund of refunds) {
    const item = refund.line.item;
    sql.exec(
      `INSERT INTO bill_return_items
         (id, bill_return, bill, bill_item, product, product_name, quantity,
          unit_price, tax_rate, discount_percent, discount_amount, line_total,
          tax_amount, refund_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      returnId,
      billId,
      item.id,
      item.product,
      item.product_name,
      refund.line.quantity,
      item.unit_price,
      item.tax_rate,
      item.discount_percent,
      refund.discount,
      refund.lineTotal,
      refund.taxAmount,
      refund.refund,
    );
  }
  writeLog(sql, {
    message: `POST /api/custom/bills/return — ${bill.bill_number} refund ${formatMoney(refundTotal)} by ${user.id}`,
    status_code: 201,
    details: `Shop: ${bill.shop} | Items: ${lines.length} | Note: ${text(input.note)}`,
    source: "billing",
    user_id: user.id,
  });
  return { return_id: returnId, bill_number: bill.bill_number, refund_total: refundTotal };
}

