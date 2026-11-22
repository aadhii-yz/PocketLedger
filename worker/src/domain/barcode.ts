import { fail, one, text } from "./util";

// Code128B patterns (bar/space widths); indices 103-106 are start/stop.
const PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312",
  "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
  "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131",
  "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
  "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
  "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321",
  "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
  "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
  "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112",
  "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
  "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412",
  "211214", "211232", "2331112",
];

const START_B = 104;
const STOP = 106;

function code128Modules(value: string): boolean[] {
  const values: number[] = [START_B];
  for (const char of value) {
    const code = char.charCodeAt(0);
    values.push(code >= 32 && code <= 126 ? code - 32 : 47); // '?' fallback
  }
  let checksum = START_B;
  for (let i = 0; i < values.length - 1; i++) checksum += values[i + 1] * (i + 1);
  values.push(checksum % 103, STOP);

  const modules: boolean[] = [];
  for (const value of values) {
    const pattern = PATTERNS[value];
    if (!pattern) throw new Error(`invalid code128 pattern ${value}`);
    for (let i = 0; i < pattern.length; i++) {
      const width = Number(pattern[i]);
      const black = i % 2 === 0;
      for (let w = 0; w < width; w++) modules.push(black);
    }
  }
  return modules;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Minimal zlib stream with stored (uncompressed) DEFLATE blocks. */
function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let offset = 0; offset < raw.length; offset += 65535) {
    const slice = raw.subarray(offset, Math.min(offset + 65535, raw.length));
    const final = offset + slice.length >= raw.length ? 1 : 0;
    const header = new Uint8Array(5);
    header[0] = final;
    header[1] = slice.length & 0xff;
    header[2] = (slice.length >> 8) & 0xff;
    header[3] = ~slice.length & 0xff;
    header[4] = (~slice.length >> 8) & 0xff;
    blocks.push(header, slice);
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(raw));
  blocks.push(adler);
  return new Uint8Array(blocks.flatMap((b) => Array.from(b)));
}

function pngGray(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter none
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlibStored(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  return new Uint8Array(parts.flatMap((p) => Array.from(p)));
}

export function barcodePng(value: string): Uint8Array {
  const modules = code128Modules(value);
  const quiet = 10;
  const totalModules = modules.length + quiet * 2;
  const scale = Math.max(1, Math.floor(300 / totalModules));
  const width = 300;
  const height = 80;
  const offset = Math.floor((width - totalModules * scale) / 2) + quiet * scale;
  const pixels = new Uint8Array(width * height).fill(255);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < modules.length; i++) {
      if (!modules[i]) continue;
      const x = offset + i * scale;
      for (let dx = 0; dx < scale && x + dx < width; dx++) {
        pixels[y * width + x + dx] = 0;
      }
    }
  }
  return pngGray(width, height, pixels);
}

export function getBarcode(sql: SqlStorage, productId: string): { png: ArrayBuffer } {
  const product = one<{ barcode: string }>(
    sql,
    "SELECT barcode FROM products WHERE id = ?",
    productId,
  );
  if (!product) fail(404, "product not found");
  if (!product.barcode) fail(404, "no barcode assigned");
  const png = barcodePng(product.barcode);
  return { png: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer };
}

export function generateBarcode(
  sql: SqlStorage,
  input: Record<string, unknown>,
): { barcode: string; product: string; png_url: string } {
  const productId = text(input.product_id);
  const product = one<{ id: string; barcode: string }>(
    sql,
    "SELECT id, barcode FROM products WHERE id = ?",
    productId,
  );
  if (!product) fail(404, "product not found");
  if (product.barcode) {
    return {
      barcode: product.barcode,
      product: product.id,
      png_url: `/api/custom/barcode/${product.id}`,
    };
  }
  let value = text(input.value);
  if (!value) {
    const row = one<{ max: number }>(
      sql,
      "SELECT COALESCE(MAX(CAST(barcode AS INTEGER)), 0) AS max FROM products WHERE barcode != ''",
    );
    value = String(Number(row?.max ?? 0) + 1).padStart(10, "0");
  }
  sql.exec("UPDATE products SET barcode = ? WHERE id = ?", value, product.id);
  return { barcode: value, product: product.id, png_url: `/api/custom/barcode/${product.id}` };
}
