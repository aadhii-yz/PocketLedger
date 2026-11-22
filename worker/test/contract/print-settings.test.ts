import { beforeAll, describe, expect, it } from "vitest";
import {
  BASE_URL,
  binary,
  custom,
  expectMessage,
  golden,
  login,
  rest,
  type Session,
} from "./helpers";
import type { ErrorBody, PrintSettingsRecord } from "./types";

// Smallest valid PNG (1x1 transparent).
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082",
  "hex",
);

const REQUIRED_FIELDS = [
  "id",
  "shop_name",
  "shop_address",
  "shop_phone",
  "gst_number",
  "receipt_footer",
  "show_customer_info",
  "show_tax_breakdown",
  "barcode_show_sku",
  "barcode_show_price",
  "receipt_printer",
  "label_printer",
  "logo",
];

describe("print settings and files", () => {
  let admin: Session;
  let manager: Session;
  let pos: Session;
  let settings: PrintSettingsRecord;

  beforeAll(async () => {
    admin = await login("admin");
    manager = await login("manager");
    pos = await login("pos");
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 1);
    expect(list.items.length).toBeGreaterThan(0);
    settings = list.items[0];
  });

  it("returns the single settings row with booleans and all read fields", async () => {
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 1);
    const row = list.items[0];
    expect(Object.keys(list).sort()).toEqual(["items", "page", "perPage", "totalItems", "totalPages"]);
    for (const field of REQUIRED_FIELDS) expect(row).toHaveProperty(field);
    expect(typeof row.show_customer_info).toBe("boolean");
    expect(typeof row.show_tax_breakdown).toBe("boolean");
    expect(typeof row.barcode_show_sku).toBe("boolean");
    expect(typeof row.barcode_show_price).toBe("boolean");
    await golden("print-settings.row", {
      row: Object.fromEntries(REQUIRED_FIELDS.map((f) => [f, row[f]])),
      envelope: { page: list.page, perPage: list.perPage, totalPages: list.totalPages },
    });
  });

  it("updates text and boolean fields as JSON", async () => {
    const updated = await admin.pb.collection("print_settings").update<PrintSettingsRecord>(settings.id, {
      shop_name: "Contract Shop",
      shop_address: "1 Test Road",
      shop_phone: "0123456789",
      gst_number: "29ABCDE1234F1Z5",
      receipt_footer: "Contract footer",
      show_customer_info: false,
      show_tax_breakdown: false,
      barcode_show_sku: false,
      barcode_show_price: false,
      label_template: "standard",
      receipt_printer: "RP3230",
      label_printer: "LP46",
    });
    expect(updated).toMatchObject({
      shop_name: "Contract Shop",
      show_customer_info: false,
      show_tax_breakdown: false,
      barcode_show_sku: false,
      barcode_show_price: false,
      label_template: "standard",
    });
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 1);
    expect(list.items[0].shop_name).toBe("Contract Shop");
    await golden("print-settings.update", {
      shop_name: list.items[0].shop_name,
      show_customer_info: list.items[0].show_customer_info,
      label_template: list.items[0].label_template,
    });
  });

  it("uploads a logo and serves the file without an Authorization header", async () => {
    const form = new FormData();
    form.set("logo", new File([TINY_PNG], "logo.png", { type: "image/png" }));
    const updated = await manager.pb
      .collection("print_settings")
      .update<PrintSettingsRecord>(settings.id, form);
    expect(updated.logo).toMatch(/^logo_.*\.png$/);

    // pb.files.getURL requires collectionId/collectionName on the record, which
    // is exactly what the shim must include.
    expect(updated.collectionId).toBeTruthy();
    expect(updated.collectionName).toBe("print_settings");
    const url = manager.pb.files.getURL(updated, updated.logo);
    expect(url).toContain(`/api/files/${updated.collectionId}/${updated.id}/${updated.logo}`);

    const anonymous = await binary(null, url.replace(BASE_URL, ""));
    expect(anonymous.status).toBe(200);
    expect(anonymous.contentType).toContain("image/png");
    expect(anonymous.bytes.subarray(1, 4).toString("ascii")).toBe("PNG");

    // The settings preview sends ?thumb=0x100. The port may ignore it, but it
    // must not fail.
    const thumb = await binary(null, url.replace(BASE_URL, "") + "?thumb=0x100");
    expect(thumb.status).toBe(200);
    await golden("print-settings.logo", {
      logo_pattern: updated.logo.replace(/^logo_.*\.png$/, "logo_<hash>.png"),
      file_status: anonymous.status,
      content_type: anonymous.contentType,
      thumb_status: thumb.status,
    });
  });

  it("removes the logo when logo is an empty string", async () => {
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 1);
    const withLogo = list.items[0];
    expect(withLogo.logo).toBeTruthy();
    const oldUrl = admin.pb.files.getURL(withLogo, withLogo.logo);

    const updated = await admin.pb.collection("print_settings").update<PrintSettingsRecord>(settings.id, {
      logo: "",
    });
    expect(updated.logo).toBe("");
    const oldFile = await binary(null, oldUrl.replace(BASE_URL, ""));
    expect(oldFile.status).toBeGreaterThanOrEqual(400);
    await golden("print-settings.logo-removed", {
      logo: updated.logo,
      old_file_status: oldFile.status,
    });
  });

  it("creates and deletes an additional settings row (no uniqueness guard exists)", async () => {
    const created = await admin.pb.collection("print_settings").create<PrintSettingsRecord>({
      shop_name: "Second Settings Row",
    });
    expect(created.id).toBeTruthy();
    const deleted = await rest(admin, `/collections/print_settings/records/${created.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    const list = await admin.pb.collection("print_settings").getList<PrintSettingsRecord>(1, 100);
    expect(list.items.some((r) => r.id === created.id)).toBe(false);
  });

  it("restricts writes to admin and manager", async () => {
    const res = await rest<ErrorBody>(pos, `/collections/print_settings/records/${settings.id}`, {
      method: "PATCH",
      body: { shop_name: "Pos Shop" },
    });
    expect(res.status).toBe(404);
    const list = await rest<ErrorBody>(null, "/collections/print_settings/records?perPage=1");
    expect(list.status).toBe(200);
    const unauth = await custom<ErrorBody>("", "/stats/dashboard");
    expectMessage(unauth, 401, "The request requires valid record authorization token.");
  });

  it("restores the fixture settings row", async () => {
    const restored = await admin.pb
      .collection("print_settings")
      .update<PrintSettingsRecord>(settings.id, {
        shop_name: settings.shop_name,
        shop_address: settings.shop_address,
        shop_phone: settings.shop_phone,
        gst_number: settings.gst_number,
        receipt_footer: settings.receipt_footer,
        show_customer_info: settings.show_customer_info,
        show_tax_breakdown: settings.show_tax_breakdown,
        barcode_show_sku: settings.barcode_show_sku,
        barcode_show_price: settings.barcode_show_price,
        receipt_printer: settings.receipt_printer,
        label_printer: settings.label_printer,
        label_template: settings.label_template,
        logo: "",
      });
    expect(restored.shop_name).toBe(settings.shop_name);
  });
});
