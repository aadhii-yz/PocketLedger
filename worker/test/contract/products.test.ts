import { beforeAll, describe, expect, it } from "vitest";
import {
  ensureCategory,
  ensureProduct,
  expectPbError,
  golden,
  login,
  rest,
  setStock,
  shops,
  uid,
  uniqueBarcode,
  type Session,
} from "./helpers";
import type { ErrorBody, ProductRecord } from "./types";

const PRODUCT_FIELDS = [
  "id",
  "collectionId",
  "collectionName",
  "name",
  "sku",
  "barcode",
  "category",
  "cost_price",
  "selling_price",
  "tax_rate",
  "details",
  "is_active",
  "created",
];

describe("products collection", () => {
  let admin: Session;
  let stock: Session;
  let pos: Session;
  let categoryId: string;
  let warehouseId: string;

  beforeAll(async () => {
    admin = await login("admin");
    stock = await login("stock");
    pos = await login("pos");
    const cat = await ensureCategory(admin, "Contract Products");
    categoryId = cat.id;
    warehouseId = (await shops(admin)).warehouse.id;
  });

  it("creates a product, defaulting is_active and serialising details as an object", async () => {
    const sku = uid("CT-PROD");
    const created = await admin.pb.collection("products").create<ProductRecord>({
      name: "Contract Product",
      sku,
      barcode: "",
      category: categoryId,
      cost_price: 12.5,
      selling_price: 25,
      tax_rate: 5,
      details: { Color: "Red", Size: "XL" },
    });
    expect(created.is_active).toBe(true);
    expect(created.details).toEqual({ Color: "Red", Size: "XL" });
    expect(created.created).toBeTruthy();
    await golden("products.create", {
      record: { ...Object.fromEntries(PRODUCT_FIELDS.map((k) => [k, created[k]])), sku: "<sku>" },
      is_active_defaulted: created.is_active,
    });
  });

  it("stores omitted details as null, like PocketBase", async () => {
    const created = await admin.pb.collection("products").create<ProductRecord>({
      name: "No Details",
      sku: uid("CT-NODET"),
      cost_price: 1,
      selling_price: 2,
    });
    const fetched = await admin.pb.collection("products").getOne<ProductRecord>(created.id);
    expect(fetched.details).toBeNull();
    expect(fetched.is_active).toBe(true);
  });

  it("rejects a duplicate SKU with the PocketBase validation envelope", async () => {
    const first = await ensureProduct(admin, {
      sku: "CT-DUP-SKU",
      name: "Duplicate SKU First",
      category: categoryId,
    });
    const res = await rest<ErrorBody>(admin, "/collections/products/records", {
      method: "POST",
      body: { name: "Second", sku: first.sku, cost_price: 1, selling_price: 2 },
    });
    expectPbError(res, 400, "Failed to create record.");
    expect(res.body.data?.sku).toEqual({
      code: "validation_not_unique",
      message: "Value must be unique.",
    });
    await golden("products.duplicate-sku", res.body);
  });

  it("rejects a duplicate barcode with the PocketBase validation envelope", async () => {
    const barcode = uniqueBarcode();
    const first = await ensureProduct(admin, {
      sku: "CT-DUP-BC-A",
      name: "Duplicate Barcode First",
      barcode,
      category: categoryId,
    });
    expect(first.barcode).toBe(barcode);
    const res = await rest<ErrorBody>(stock, "/collections/products/records", {
      method: "POST",
      body: { name: "Second", sku: uid("CT-DUP-BC"), barcode, cost_price: 1, selling_price: 2 },
    });
    expectPbError(res, 400, "Failed to create record.");
    expect(res.body.data?.barcode).toEqual({
      code: "validation_not_unique",
      message: "Value must be unique.",
    });
  });

  it("allows multiple products with an empty barcode", async () => {
    const a = await admin.pb.collection("products").create<ProductRecord>({
      name: "Blank Barcode A",
      sku: uid("CT-BLANK"),
      barcode: "",
      cost_price: 1,
      selling_price: 2,
    });
    const b = await admin.pb.collection("products").create<ProductRecord>({
      name: "Blank Barcode B",
      sku: uid("CT-BLANK"),
      barcode: "",
      cost_price: 1,
      selling_price: 2,
    });
    expect(a.id).not.toBe(b.id);
  });

  it("updates a product and returns the new values", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-UPDATE",
      name: "Before Update",
      category: categoryId,
      selling_price: 10,
    });
    const updated = await admin.pb.collection("products").update<ProductRecord>(product.id, {
      name: "After Update",
      selling_price: 19.99,
      details: { Finish: "Matte" },
    });
    expect(updated.name).toBe("After Update");
    expect(updated.selling_price).toBeCloseTo(19.99);
    expect(updated.details).toEqual({ Finish: "Matte" });
  });

  it("hard-deletes an unreferenced product", async () => {
    const product = await admin.pb.collection("products").create<ProductRecord>({
      name: "Unreferenced",
      sku: uid("CT-HARD"),
      cost_price: 1,
      selling_price: 2,
    });
    await admin.pb.collection("products").delete(product.id);
    const res = await rest<ErrorBody>(admin, `/collections/products/records/${product.id}`);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ status: 404, message: "The requested resource wasn't found." });
  });

  it("soft-deletes a referenced product and hides it from active lists", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-SOFT",
      name: "Referenced Product",
      category: categoryId,
    });
    await setStock(admin, product.id, warehouseId, 1);
    await admin.pb.collection("products").delete(product.id);

    const kept = await admin.pb.collection("products").getOne<ProductRecord>(product.id);
    expect(kept.is_active).toBe(false);

    const active = await admin.pb.collection("products").getFullList<ProductRecord>({
      filter: "is_active = true",
    });
    expect(active.some((p) => p.id === product.id)).toBe(false);
    await golden("products.soft-delete", {
      id: kept.id,
      is_active: kept.is_active,
      visible_in_active_list: active.some((p) => p.id === product.id),
    });
  });

  it("expands the category on list requests", async () => {
    const list = await admin.pb.collection("products").getList<ProductRecord>(1, 3, {
      filter: 'is_active = true && category != ""',
      expand: "category",
      sort: "-created",
    });
    const withCategory = list.items.find((p) => p.expand?.category);
    expect(withCategory, "the fixture has categorised products").toBeTruthy();
    expect(withCategory?.expand?.category?.name).toBeTruthy();
    await golden("products.list.expand-category", {
      envelope_keys: Object.keys(list).sort(),
      first: withCategory
        ? {
            sku: "<sku>",
            category_name: withCategory.expand?.category?.name,
            has_category_id: Boolean(withCategory.category),
          }
        : null,
    });
  });

  it("enforces collection rules for pos and allows stock_entry", async () => {
    const denied = await rest<ErrorBody>(pos, "/collections/products/records", {
      method: "POST",
      body: { name: "Pos Product", sku: uid("CT-POS"), cost_price: 1, selling_price: 2 },
    });
    expectPbError(denied, 400, "Failed to create record.");

    const allowed = await rest(stock, "/collections/products/records", {
      method: "POST",
      body: { name: "Stock Product", sku: uid("CT-STK"), cost_price: 1, selling_price: 2 },
    });
    expect(allowed.status).toBe(200);
    await golden("products.rule.pos-create", denied.body);
  });

  it("validates required number fields", async () => {
    const res = await rest<ErrorBody>(stock, "/collections/products/records", {
      method: "POST",
      body: { name: "No Prices", sku: uid("CT-NOPRICE") },
    });
    expectPbError(res, 400, "Failed to create record.");
    expect(res.body.data?.cost_price).toEqual({
      code: "validation_required",
      message: "Cannot be blank.",
    });
    expect(res.body.data?.selling_price).toEqual({
      code: "validation_required",
      message: "Cannot be blank.",
    });
  });

  it("denies pos deletion with 404 (rule-hidden record)", async () => {
    const product = await ensureProduct(admin, {
      sku: "CT-POS-DEL",
      name: "Pos Delete Denied",
      category: categoryId,
    });
    const res = await rest(pos, `/collections/products/records/${product.id}`, { method: "DELETE" });
    expect(res.status).toBe(404);
    const stillThere = await admin.pb.collection("products").getOne<ProductRecord>(product.id);
    expect(stillThere.is_active).toBe(true);
  });
});
