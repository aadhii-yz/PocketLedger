import { beforeAll, describe, expect, it } from "vitest";
import {
  ensureCategory,
  ensureProduct,
  golden,
  login,
  rest,
  shops,
  type Session,
} from "./helpers";
import type {
  BillItemRecord,
  BillRecord,
  BillReturnItemRecord,
  BillReturnRecord,
  ErrorBody,
  LocationRecord,
  PrintSettingsRecord,
  ProductRecord,
  StockMovementRecord,
  StockRecord,
  SystemLogRecord,
  UserRecord,
  VendorRecord,
} from "./types";

const METADATA_KEYS = ["id", "collectionId", "collectionName", "created", "updated"];

describe("frontend query surface", () => {
  let admin: Session;
  let pos: Session;
  let shopId: string;
  let warehouseId: string;

  beforeAll(async () => {
    admin = await login("admin");
    pos = await login("pos");
    const s = await shops(admin);
    shopId = s.main.id;
    warehouseId = s.warehouse.id;
    await ensureCategory(admin, "Contract Lists");
    await ensureProduct(admin, {
      sku: "CT-LIST-PROD",
      name: "List Product",
      category: (await ensureCategory(admin, "Contract Lists")).id,
      barcode: "0000000777",
    });
  });

  it("locations: active-shop, warehouse and name queries", async () => {
    const activeShops = await admin.pb.collection("locations").getFullList<LocationRecord>({
      filter: "type = 'shop' && is_active = true",
      sort: "name",
    });
    const allShops = await admin.pb.collection("locations").getFullList<LocationRecord>({
      filter: "type = 'shop'",
      sort: "name",
    });
    const warehouses = await admin.pb.collection("locations").getFullList<LocationRecord>({
      filter: "type = 'warehouse' && is_active = true",
    });
    const all = await admin.pb.collection("locations").getFullList<LocationRecord>({ sort: "name" });
    const active = await admin.pb.collection("locations").getFullList<LocationRecord>({
      filter: "is_active = true",
      sort: "name",
    });
    expect(activeShops.every((l) => l.type === "shop" && l.is_active !== false)).toBe(true);
    expect(allShops.length).toBeGreaterThanOrEqual(activeShops.length);
    expect(warehouses).toHaveLength(1);
    expect(all.length).toBeGreaterThanOrEqual(active.length);
    await golden("lists.locations.metadata", {
      metadata: METADATA_KEYS.filter((k) => activeShops[0] && k in activeShops[0]),
      fields: Object.keys(activeShops[0] ?? {}).sort(),
    });
  });

  it("products: active filters, expands, barcode and category counters", async () => {
    const active = await admin.pb.collection("products").getFullList<ProductRecord>({
      filter: "is_active = true",
      expand: "category",
      sort: "name",
    });
    const newest = await admin.pb.collection("products").getFullList<ProductRecord>({
      filter: "is_active = true",
      expand: "category",
      sort: "-created",
    });
    const plain = await admin.pb.collection("products").getFullList<ProductRecord>({
      filter: "is_active = true",
    });
    expect(active.every((p) => p.is_active !== false)).toBe(true);
    expect(active[0].expand?.category).toBeTruthy();
    expect(newest[0].created).toBeTruthy();
    expect(plain.length).toBe(active.length);

    const categoryId = active[0].category;
    const inCategory = await admin.pb.collection("products").getList<ProductRecord>(1, 1, {
      filter: `category = "${categoryId}"`,
    });
    const noCategory = await admin.pb.collection("products").getList<ProductRecord>(1, 1, {
      filter: 'category = ""',
    });
    const withBarcode = await admin.pb.collection("products").getList<ProductRecord>(1, 1, {
      filter: 'barcode != ""',
      sort: "-barcode",
    });
    expect(inCategory.totalItems).toBeGreaterThan(0);
    expect(noCategory.totalItems).toBeGreaterThanOrEqual(0);
    expect(withBarcode.totalItems).toBeGreaterThan(0);
    expect(withBarcode.items[0].barcode).toBeTruthy();
    await golden("lists.products.metadata", {
      metadata: METADATA_KEYS.filter((k) => k in active[0]),
      category_expand_key: active[0].expand?.category ? "category" : null,
      paging_keys: Object.keys(inCategory).sort(),
    });
  });

  it("stock: filters, sparse fields and nested expands", async () => {
    const byLocation = await admin.pb.collection("stock").getFullList<StockRecord>({
      filter: `location = "${shopId}"`,
    });
    const positive = await admin.pb.collection("stock").getFullList<StockRecord>({
      filter: `location = "${shopId}" && quantity > 0`,
      fields: "id,product,quantity",
    });
    const productExpand = await admin.pb.collection("stock").getFullList<StockRecord>({
      expand: "product,product.category",
    });
    const fullExpand = await admin.pb.collection("stock").getFullList<StockRecord>({
      expand: "product,product.category,location",
    });
    const locationExpand = await admin.pb.collection("stock").getFullList<StockRecord>({
      expand: "product,location",
    });
    const sparse = await admin.pb.collection("stock").getFullList<StockRecord>({
      fields: "product,location,quantity,low_stock_threshold",
    });
    const pair = await admin.pb.collection("stock").getFullList<StockRecord>({
      filter: `product = "${byLocation[0].product}" && location = "${shopId}"`,
    });

    expect(byLocation.length).toBeGreaterThan(0);
    expect(positive.every((s) => s.quantity > 0)).toBe(true);
    expect(Object.keys(positive[0]).sort()).toEqual(["id", "product", "quantity"]);
    expect(productExpand[0].expand?.product).toBeTruthy();
    expect(fullExpand[0].expand?.location).toBeTruthy();
    expect(locationExpand[0].expand?.location?.name).toBeTruthy();
    expect(sparse[0]).not.toHaveProperty("expand");
    expect(Object.keys(sparse[0]).sort()).toEqual(["location", "low_stock_threshold", "product", "quantity"]);
    expect(pair).toHaveLength(1);
    await golden("lists.stock.metadata", {
      metadata: METADATA_KEYS.filter((k) => k in fullExpand[0]),
      product_expand_keys: Object.keys(fullExpand[0].expand?.product ?? {}).sort(),
      has_nested_category: "expand" in (fullExpand[0].expand?.product ?? {}),
      location_expand_name: fullExpand[0].expand?.location?.name,
    });
  });

  it("stock movements: product + sale filter and sparse fields", async () => {
    const sales = await admin.pb.collection("stock_movements").getFullList<StockMovementRecord>({
      filter: `product = "${(await admin.pb.collection("products").getList<ProductRecord>(1, 1)).items[0].id}" && type = "sale"`,
      fields: "location,quantity",
    });
    expect(Array.isArray(sales)).toBe(true);
    if (sales.length > 0) {
      expect(Object.keys(sales[0]).sort()).toEqual(["location", "quantity"]);
      expect(sales[0].quantity).toBeLessThan(0);
    }
  });

  it("vendors: list sort and metadata", async () => {
    const vendors = await admin.pb.collection("vendors").getFullList<VendorRecord>({ sort: "name" });
    expect(Array.isArray(vendors)).toBe(true);
    await golden("lists.vendors.metadata", {
      metadata: METADATA_KEYS.filter((k) => vendors[0] && k in vendors[0]),
      keys: Object.keys(vendors[0] ?? {}).sort(),
    });
  });

  it("bills: shop/status/date/search filters, expands, sorting and paging", async () => {
    const byShop = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter: `shop = "${shopId}"`,
      sort: "-created",
    });
    const byShopPaged = await admin.pb.collection("bills").getList<BillRecord>(1, 2, {
      filter: `shop = "${shopId}"`,
      sort: "-created",
    });
    const paid = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter: "payment_status = 'paid'",
      sort: "-created",
    });
    const paidShopRange = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter: `payment_status = 'paid' && shop = "${shopId}" && created >= "2026-11-01 00:00:00.000Z"`,
      sort: "-created",
    });
    const dateRange = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter:
        'created >= "2026-11-01 00:00:00.000Z" && created <= "2026-12-01 00:00:00.000Z"',
      sort: "-created",
      expand: "shop",
    });
    const search = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter: `shop = "${shopId}" && bill_number ~ "INV-08"`,
      sort: "-created",
      expand: "shop",
    });
    const searchLower = await admin.pb.collection("bills").getFullList<BillRecord>({
      filter: `shop = "${shopId}" && bill_number ~ "inv-08"`,
      sort: "-created",
    });
    const one = await admin.pb.collection("bills").getOne<BillRecord>(byShop[0].id, {
      expand: "shop",
    });

    expect(byShop.length).toBeGreaterThan(0);
    expect(byShopPaged.perPage).toBe(2);
    expect(byShopPaged.items).toHaveLength(2);
    expect(byShopPaged.totalPages).toBe(Math.ceil(byShopPaged.totalItems / 2));
    expect(paid.every((b) => b.payment_status === "paid")).toBe(true);
    expect(paidShopRange.every((b) => b.shop === shopId)).toBe(true);
    expect(dateRange[0].expand?.shop?.name).toBeTruthy();
    expect(search.length).toBeGreaterThan(0);
    expect(searchLower.length).toBe(search.length);
    expect(one.expand?.shop?.name).toBeTruthy();
    await golden("lists.bills.metadata", {
      metadata: METADATA_KEYS.filter((k) => k in byShop[0]),
      paging_keys: Object.keys(byShopPaged).sort(),
      search_count_positive: search.length > 0,
      case_insensitive: searchLower.length === search.length,
    });
  });

  it("bill items, returns and return items: bill filters and sorts", async () => {
    const bills = await admin.pb.collection("bills").getList<BillRecord>(1, 50, {
      filter: "payment_status = 'paid'",
      sort: "-created",
    });
    let withReturn: BillRecord | undefined;
    for (const bill of bills.items) {
      const count = await admin.pb.collection("bill_returns").getList(1, 1, {
        filter: `bill = "${bill.id}"`,
      });
      if (count.totalItems > 0) {
        withReturn = bill;
        break;
      }
    }
    expect(withReturn, "fixture has at least one returned bill").toBeTruthy();
    const billId = withReturn?.id ?? "";

    const items = await admin.pb.collection("bill_items").getFullList<BillItemRecord>({
      filter: `bill = "${billId}"`,
      sort: "product_name",
    });
    const returns = await admin.pb.collection("bill_returns").getFullList<BillReturnRecord>({
      filter: `bill = "${billId}"`,
      sort: "-created",
    });
    const returnItems = await admin.pb.collection("bill_return_items").getFullList<BillReturnItemRecord>({
      filter: `bill = "${billId}"`,
      sort: "created",
    });
    expect(items.length).toBeGreaterThan(0);
    expect(returns.length).toBeGreaterThan(0);
    expect(returnItems.length).toBeGreaterThan(0);
    expect(returnItems[0].bill_item).toBeTruthy();
    await golden("lists.returns.metadata", {
      item_metadata: METADATA_KEYS.filter((k) => k in items[0]),
      return_metadata: METADATA_KEYS.filter((k) => k in returns[0]),
      return_item_metadata: METADATA_KEYS.filter((k) => k in returnItems[0]),
    });
  });

  it("users and logs: paged queries and system metadata", async () => {
    const users = await admin.pb.collection("users").getFullList<UserRecord>({ sort: "-created" });
    const logs = await admin.pb.collection("system_logs").getList<SystemLogRecord>(1, 200, {
      sort: "-created",
    });
    expect(users.length).toBeGreaterThanOrEqual(4);
    expect(logs.items.length).toBeLessThanOrEqual(200);
    expect(logs.page).toBe(1);
    expect(logs.perPage).toBe(200);
    await golden("lists.users-logs.metadata", {
      user_metadata: METADATA_KEYS.filter((k) => k in users[0]),
      log_metadata: METADATA_KEYS.filter((k) => k in logs.items[0]),
    });
  });

  it("print settings: getList(1,1) and file metadata", async () => {
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 1);
    expect(list.items).toHaveLength(1);
    expect(list.items[0].collectionId).toBeTruthy();
    expect(list.items[0].collectionName).toBe("print_settings");
    await golden("lists.print-settings.metadata", {
      metadata: METADATA_KEYS.filter((k) => k in list.items[0]),
      has_logo_field: "logo" in list.items[0],
    });
  });

  it("rejects unknown filter fields and operators", async () => {
    const unknownField = await rest<ErrorBody>(admin, "/collections/products/records?filter=bogus%20%3D%20%221%22");
    expect(unknownField.status).toBe(400);
    const unknownOperator = await rest<ErrorBody>(
      admin,
      `/collections/products/records?filter=${encodeURIComponent('name % "x"')}`,
    );
    expect(unknownOperator.status).toBe(400);
    await golden("lists.invalid-filter", {
      unknown_field: unknownField.body,
      unknown_operator: unknownOperator.body,
    });
  });

  it("keeps open read rules for pos on stock and bill line items", async () => {
    const stock = await pos.pb.collection("stock").getFullList<StockRecord>({
      filter: `location = "${warehouseId}"`,
    });
    expect(Array.isArray(stock)).toBe(true);
    const lines = await pos.pb.collection("bill_items").getList(1, 1);
    expect(lines.totalItems).toBeGreaterThan(0);
  });
});
