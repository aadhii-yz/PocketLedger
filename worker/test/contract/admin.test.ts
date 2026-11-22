import PocketBase from "pocketbase";
import { beforeAll, describe, expect, it } from "vitest";
import {
  custom,
  ensureVendor,
  expectMessage,
  expectPbError,
  golden,
  login,
  rest,
  shops,
  uid,
  type Session,
} from "./helpers";
import type {
  ErrorBody,
  LocationRecord,
  SystemLogRecord,
  UserRecord,
  VendorRecord,
} from "./types";

describe("locations", () => {
  let admin: Session;
  let warehouseId: string;

  beforeAll(async () => {
    admin = await login("admin");
    warehouseId = (await shops(admin)).warehouse.id;
  });

  it("lists only active locations sorted by name", async () => {
    const res = await custom<LocationRecord[]>(admin, "/locations");
    expect(res.status).toBe(200);
    expect(res.body.every((l) => l.is_active !== false)).toBe(true);
    const names = res.body.map((l) => l.name);
    expect(names).toEqual([...names].sort());
    const warehouse = res.body.find((l) => l.name === "Central Warehouse");
    await golden("locations.list", { warehouse, active_count_positive: res.body.length > 0 });
  });

  it("filters by type", async () => {
    const shopsOnly = await custom<LocationRecord[]>(admin, "/locations?type=shop");
    expect(shopsOnly.body.every((l) => l.type === "shop")).toBe(true);
    const warehouses = await custom<LocationRecord[]>(admin, "/locations?type=warehouse");
    expect(warehouses.body).toHaveLength(1);
    expect(warehouses.body[0].id).toBe(warehouseId);
    const ignored = await custom<LocationRecord[]>(admin, "/locations?type=bogus");
    expect(ignored.body.length).toBeGreaterThan(0);
    expect(ignored.body.every((l) => l.is_active !== false)).toBe(true);
  });

  it("creates a shop, defaults active, and patches mutable fields", async () => {
    const name = uid("Contract Shop");
    const created = await custom<{ id: string; name: string; type: string; is_active: boolean }>(
      admin,
      "/locations",
      { method: "POST", body: { name, type: "shop", address: "1 Road", phone: "123" } },
    );
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name, type: "shop", is_active: true });

    const hidden = await custom<{ id: string }>(admin, "/locations", {
      method: "POST",
      body: { name: uid("Inactive Shop"), type: "shop", is_active: false },
    });
    expect(hidden.status).toBe(201);
    const active = await custom<LocationRecord[]>(admin, "/locations");
    expect(active.body.some((l) => l.id === hidden.body.id)).toBe(false);

    const patched = await custom<LocationRecord>(admin, `/locations/${created.body.id}`, {
      method: "PATCH",
      body: { name: `${name} Renamed`, address: "2 Road", phone: "456" },
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id: created.body.id,
      name: `${name} Renamed`,
      address: "2 Road",
      phone: "456",
      type: "shop",
      is_active: true,
    });
    await golden("locations.create-patch", {
      created: { ...created.body, name: "<shop_name>" },
      patched: { ...patched.body, name: "<shop_name> Renamed" },
    });
  });

  it("validates location creation and type changes", async () => {
    const noName = await custom<ErrorBody>(admin, "/locations", { method: "POST", body: {} });
    expectMessage(noName, 400, "name is required");
    const badType = await custom<ErrorBody>(admin, "/locations", {
      method: "POST",
      body: { name: "X", type: "office" },
    });
    expectMessage(badType, 400, "type must be 'warehouse' or 'shop'");

    const shop = (await shops(admin)).main;
    const typeChange = await custom<ErrorBody>(admin, `/locations/${shop.id}`, {
      method: "PATCH",
      body: { type: "warehouse" },
    });
    expectMessage(typeChange, 400, "changing location type is not allowed");
    const missing = await custom<ErrorBody>(admin, "/locations/000000000000000", {
      method: "PATCH",
      body: { name: "X" },
    });
    expectMessage(missing, 404, "location not found");
  });

  it("allows only one warehouse", async () => {
    const res = await custom<ErrorBody>(admin, "/locations", {
      method: "POST",
      body: { name: uid("Second Warehouse"), type: "warehouse" },
    });
    expectMessage(res, 422, "only one warehouse is allowed");
    await golden("locations.one-warehouse", res.body);
  });

  it("blocks deleting a location referenced by stock, bills or transfers", async () => {
    const res = await rest<ErrorBody>(admin, `/collections/locations/records/${warehouseId}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      "Cannot delete a location that has associated stock, bills, or transfers.",
    );
    await golden("locations.delete-blocked", res.body);
  });

  it("deletes an unreferenced location", async () => {
    const created = await custom<{ id: string }>(admin, "/locations", {
      method: "POST",
      body: { name: uid("Delete Shop"), type: "shop" },
    });
    const res = await rest(admin, `/collections/locations/records/${created.body.id}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(204);
    const get = await rest<ErrorBody>(admin, `/collections/locations/records/${created.body.id}`);
    expect(get.status).toBe(404);
  });
});

describe("vendors", () => {
  let admin: Session;
  let stock: Session;

  beforeAll(async () => {
    admin = await login("admin");
    stock = await login("stock");
  });

  it("creates, lists, updates and deletes a vendor", async () => {
    const rawName = `  ${uid("Vendor")}  `;
    const created = await custom<VendorRecord>(stock, "/vendors", {
      method: "POST",
      body: { name: rawName, phone: "555", address: "Addr", note: "Note" },
    });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe(rawName.trim());
    expect(created.body).toMatchObject({ phone: "555", address: "Addr", note: "Note" });

    const listed = await custom<VendorRecord[]>(admin, "/vendors");
    const names = listed.body.map((v) => v.name);
    expect(names).toEqual([...names].sort());
    expect(listed.body.some((v) => v.id === created.body.id)).toBe(true);

    const collectionList = await admin.pb.collection("vendors").getFullList<VendorRecord>({
      sort: "name",
    });
    expect(collectionList.map((v) => v.id)).toEqual(listed.body.map((v) => v.id));

    const updated = await custom<VendorRecord>(admin, `/vendors/${created.body.id}`, {
      method: "PATCH",
      body: { name: `${created.body.name} Updated`, phone: "777", address: "", note: "" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ id: created.body.id, phone: "777", address: "", note: "" });

    const deleted = await custom(admin, `/vendors/${created.body.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ status: "ok" });
    const get = await rest(admin, `/collections/vendors/records/${created.body.id}`);
    expect(get.status).toBe(404);
    await golden("vendors.crud", {
      created: { name: "<vendor>", phone: created.body.phone },
      updated: { phone: updated.body.phone },
    });
  });

  it("requires a vendor name", async () => {
    const res = await custom<ErrorBody>(stock, "/vendors", {
      method: "POST",
      body: { name: "   " },
    });
    expectMessage(res, 400, "vendor name is required");
  });

  it("404s updates and deletes of unknown vendors", async () => {
    const update = await custom<ErrorBody>(admin, "/vendors/000000000000000", {
      method: "PATCH",
      body: { name: "X" },
    });
    expectMessage(update, 404, "vendor not found");
    const del = await custom<ErrorBody>(admin, "/vendors/000000000000000", { method: "DELETE" });
    expectMessage(del, 404, "vendor not found");
  });

  it("keeps the custom and collection list consistent", async () => {
    const vendor = await ensureVendor(admin, uid("Vendor Consistent"));
    const customList = await custom<VendorRecord[]>(admin, "/vendors");
    const collection = await admin.pb.collection("vendors").getOne<VendorRecord>(vendor.id);
    expect(customList.body.find((v) => v.id === vendor.id)?.name).toBe(collection.name);
  });
});

describe("users", () => {
  let admin: Session;
  let manager: Session;
  let shopId: string;

  beforeAll(async () => {
    admin = await login("admin");
    manager = await login("manager");
    shopId = (await shops(admin)).main.id;
  });

  it("lists users with email and the fields the pages read", async () => {
    const res = await custom<UserRecord[]>(admin, "/users");
    expect(res.status).toBe(200);
    const me = res.body.find((u) => u.email === admin.record.email);
    expect(me).toMatchObject({
      id: admin.record.id,
      role: "admin",
      verified: true,
    });
    expect(typeof me?.created).toBe("string");
    expect(res.body.every((u) => typeof u.email === "string")).toBe(true);
    const managerRes = await custom<UserRecord[]>(manager, "/users");
    expect(managerRes.status).toBe(200);
    await golden("users.list-row", {
      email: me?.email,
      role: me?.role,
      verified: me?.verified,
      has_created: typeof me?.created === "string",
      has_last_reset_sent: "lastResetSent" in (me ?? {}),
    });
  });

  it("creates, updates, changes password and deletes a user", async () => {
    const email = `${uid("user")}@pocketledger.test`;
    const password = "initial-pass-123";
    const created = await admin.pb.collection("users").create<UserRecord>({
      email,
      password,
      passwordConfirm: password,
      name: "Contract User",
      role: "pos",
      assigned_shop: shopId,
      verified: true,
    });
    expect(created.role).toBe("pos");
    expect(created.assigned_shop).toBe(shopId);

    const client = new PocketBase(process.env.PB_URL ?? "http://127.0.0.1:18090");
    client.autoCancellation(false);
    await client.collection("users").authWithPassword(email, password);

    const updated = await admin.pb.collection("users").update<UserRecord>(created.id, {
      name: "Contract User Updated",
      email,
      role: "pos",
      assigned_shop: shopId,
    });
    expect(updated.name).toBe("Contract User Updated");

    const newPassword = "changed-pass-456";
    await admin.pb.collection("users").update(created.id, {
      password: newPassword,
      passwordConfirm: newPassword,
    });
    const relogin = new PocketBase(process.env.PB_URL ?? "http://127.0.0.1:18090");
    await relogin.collection("users").authWithPassword(email, newPassword);

    await admin.pb.collection("users").delete(created.id);
    const get = await rest(admin, `/collections/users/records/${created.id}`);
    expect(get.status).toBe(404);
    await golden("users.crud", { role: created.role, assigned_shop_matches: created.assigned_shop === shopId });
  });

  it("returns the PocketBase validation envelope for duplicate emails and bad roles", async () => {
    const duplicate = await rest<ErrorBody>(admin, "/collections/users/records", {
      method: "POST",
      body: {
        email: admin.record.email,
        password: "whatever-123",
        passwordConfirm: "whatever-123",
        name: "Dup",
        role: "pos",
      },
    });
    expectPbError(duplicate, 400, "Failed to create record.");
    expect(duplicate.body.data?.email).toEqual({
      code: "validation_not_unique",
      message: "Value must be unique.",
    });

    const badRole = await rest<ErrorBody>(admin, "/collections/users/records", {
      method: "POST",
      body: {
        email: `${uid("badrole")}@pocketledger.test`,
        password: "whatever-123",
        passwordConfirm: "whatever-123",
        name: "Bad Role",
        role: "owner",
      },
    });
    expectPbError(badRole, 400, "Failed to create record.");
    expect(badRole.body.data?.role).toBeTruthy();
  });

  it("lets a manager create an admin (parity with the current rules; tracked as a follow-up)", async () => {
    const email = `${uid("mgr-admin")}@pocketledger.test`;
    const created = await manager.pb.collection("users").create<UserRecord>({
      email,
      password: "manager-made-123",
      passwordConfirm: "manager-made-123",
      name: "Manager Made Admin",
      role: "admin",
      verified: true,
    });
    expect(created.role).toBe("admin");
    await admin.pb.collection("users").delete(created.id);
  });
});

describe("system logs", () => {
  let admin: Session;
  let pos: Session;

  beforeAll(async () => {
    admin = await login("admin");
    pos = await login("pos");
  });

  it("accepts a frontend log entry and exposes it to admins", async () => {
    const marker = uid("log");
    const res = await custom(pos, "/logs", {
      method: "POST",
      body: {
        level: "WARNING",
        message: marker,
        status_code: 418,
        details: "details",
        source: "billing",
      },
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ status: "ok" });

    const logs = await custom<SystemLogRecord[]>(admin, "/logs");
    expect(logs.status).toBe(200);
    expect(logs.body.length).toBeLessThanOrEqual(200);
    const row = logs.body.find((l) => l.message === marker);
    expect(row).toMatchObject({
      level: "WARNING",
      status_code: 418,
      details: "details",
      source: "billing",
      user_id: pos.record.id,
    });
    await golden("logs.create", { ...row, message: "<log>" });
  });

  it("defaults level and source", async () => {
    const marker = uid("default-log");
    const res = await custom(pos, "/logs", {
      method: "POST",
      body: { message: marker },
    });
    expect(res.status).toBe(201);
    const logs = await custom<SystemLogRecord[]>(admin, "/logs");
    const row = logs.body.find((l) => l.message === marker);
    expect(row).toMatchObject({ level: "INFO", source: "system" });
  });

  it("writes operation logs inside the transaction", async () => {
    const before = await custom<SystemLogRecord[]>(admin, "/logs");
    const marker = uid("op-log");
    const stock = await login("stock");
    const shopsInfo = await shops(admin);
    const product = await admin.pb.collection("products").create({
      name: marker,
      sku: uid("CT-LOG"),
      cost_price: 1,
      selling_price: 2,
    });
    const res = await custom(stock, "/stock/adjust", {
      method: "POST",
      body: {
        product_id: product.id,
        location_id: shopsInfo.warehouse.id,
        quantity: 1,
        type: "purchase",
        note: marker,
      },
    });
    expect(res.status).toBe(200);
    const after = await custom<SystemLogRecord[]>(admin, "/logs");
    expect(after.body.length).toBeGreaterThanOrEqual(before.body.length);
    expect(after.body.some((l) => l.details?.includes(marker))).toBe(true);
  });

  it("rejects unauthenticated log reads", async () => {
    const res = await custom<ErrorBody>("", "/logs");
    expectMessage(res, 401, "The request requires valid record authorization token.");
  });
});
