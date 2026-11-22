import { beforeAll, describe, expect, it } from "vitest";
import {
  binary,
  custom,
  ensureCategory,
  ensureProduct,
  expectMessage,
  golden,
  login,
  pngSize,
  uid,
  uniqueBarcode,
  type Session,
} from "./helpers";
import type { ErrorBody, ProductRecord } from "./types";

interface BarcodeResponse {
  barcode: string;
  product: string;
  png_url: string;
}

describe("barcode", () => {
  let admin: Session;
  let pos: Session;
  let categoryId: string;
  let existing: ProductRecord;

  beforeAll(async () => {
    admin = await login("admin");
    pos = await login("pos");
    categoryId = (await ensureCategory(admin, "Contract Barcode")).id;
    existing = await ensureProduct(admin, {
      sku: "CT-BARCODE-EXIST",
      name: "Barcode Existing",
      barcode: uniqueBarcode(),
      category: categoryId,
    });
  });

  it("returns a 300x80 Code128 PNG for a product with a barcode", async () => {
    const res = await binary(admin, `/api/custom/barcode/${existing.id}`);
    expect(res.status).toBe(200);
    expect(res.contentType).toBe("image/png");
    expect(pngSize(res.bytes)).toEqual({ width: 300, height: 80, signature: "PNG" });
    await golden("barcode.png", {
      status: res.status,
      content_type: res.contentType,
      width: 300,
      height: 80,
      signature: "PNG",
    });
  });

  it("requires authentication", async () => {
    const res = await binary(null, `/api/custom/barcode/${existing.id}`);
    expect(res.status).toBe(401);
  });

  it("404s unknown products and products without a barcode", async () => {
    const unknown = await custom<ErrorBody>(admin, "/barcode/000000000000000");
    expectMessage(unknown, 404, "product not found");

    const blank = await ensureProduct(admin, {
      sku: "CT-BARCODE-BLANK",
      name: "Barcode Blank",
      barcode: "",
      category: categoryId,
    });
    const noBarcode = await custom<ErrorBody>(admin, `/barcode/${blank.id}`);
    expectMessage(noBarcode, 404, "no barcode assigned");
  });

  it("generates the next 10-digit barcode and returns it unchanged afterwards", async () => {
    const product = await ensureProduct(admin, {
      sku: uid("CT-BARCODE-GEN"),
      name: "Barcode Generated",
      barcode: "",
      category: categoryId,
    });
    const first = await custom<BarcodeResponse>(admin, "/barcode/generate", {
      method: "POST",
      body: { product_id: product.id },
    });
    expect(first.status).toBe(200);
    expect(first.body.barcode).toMatch(/^\d{10}$/);
    expect(first.body.product).toBe(product.id);
    expect(first.body.png_url).toBe(`/api/custom/barcode/${product.id}`);
    const value = BigInt(first.body.barcode);

    const secondProduct = await ensureProduct(admin, {
      sku: uid("CT-BARCODE-GEN"),
      name: "Barcode Generated Two",
      barcode: "",
      category: categoryId,
    });
    const second = await custom<BarcodeResponse>(admin, "/barcode/generate", {
      method: "POST",
      body: { product_id: secondProduct.id },
    });
    expect(second.status).toBe(200);
    expect(BigInt(second.body.barcode)).toBe(value + 1n);

    const again = await custom<BarcodeResponse>(admin, "/barcode/generate", {
      method: "POST",
      body: { product_id: product.id },
    });
    expect(again.body.barcode).toBe(first.body.barcode);

    const png = await binary(admin, first.body.png_url);
    expect(png.status).toBe(200);
    expect(pngSize(png.bytes).width).toBe(300);
  });

  it("accepts an explicit barcode value", async () => {
    const product = await ensureProduct(admin, {
      sku: uid("CT-BARCODE-CUSTOM"),
      name: "Barcode Custom",
      barcode: "",
      category: categoryId,
    });
    const value = uid("CUSTOM");
    const res = await custom<BarcodeResponse>(admin, "/barcode/generate", {
      method: "POST",
      body: { product_id: product.id, value },
    });
    expect(res.status).toBe(200);
    expect(res.body.barcode).toBe(value);
    const fetched = await admin.pb.collection("products").getOne<ProductRecord>(product.id);
    expect(fetched.barcode).toBe(value);
  });

  it("404s generating for an unknown product", async () => {
    const res = await custom<ErrorBody>(admin, "/barcode/generate", {
      method: "POST",
      body: { product_id: "000000000000000" },
    });
    expectMessage(res, 404, "product not found");
  });

  it("denies barcode generation to pos", async () => {
    const res = await custom<ErrorBody>(pos, "/barcode/generate", {
      method: "POST",
      body: { product_id: existing.id },
    });
    expectMessage(res, 403, "insufficient role");
  });
});
