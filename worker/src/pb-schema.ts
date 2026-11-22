/** PocketBase collection metadata used by the records shim. */

export type FieldKind =
  | "text"
  | "number"
  | "bool"
  | "json"
  | "select"
  | "relation"
  | "email"
  | "password"
  | "file";

export interface FieldSpec {
  kind: FieldKind;
  required?: boolean;
  values?: readonly string[];
  relation?: string;
}

export type ReadRule = "public" | "auth" | "admin" | "adminManager" | "stock" | "billsOwn";
export type WriteRule =
  | "none"
  | "auth"
  | "admin"
  | "adminManager"
  | "stock"
  | "billing"
  | "billsCreate";

export interface CollectionSpec {
  name: string;
  id: string;
  created: boolean;
  updated: boolean;
  fields: Record<string, FieldSpec>;
  read: ReadRule;
  create: WriteRule;
  update: WriteRule;
  delete: WriteRule;
  /** Relations are normal fields plus this map for expand/filter handling. */
  relations: Record<string, string>;
}

const ROLE_VALUES = ["admin", "manager", "pos", "stock_entry"] as const;

function text(required = false): FieldSpec {
  return { kind: "text", required };
}
function number(required = false): FieldSpec {
  return { kind: "number", required };
}
function bool(): FieldSpec {
  return { kind: "bool" };
}
function json(): FieldSpec {
  return { kind: "json" };
}
function select(values: readonly string[], required = false): FieldSpec {
  return { kind: "select", values, required };
}
function relation(collection: string): FieldSpec {
  return { kind: "relation", relation: collection };
}

export const COLLECTIONS: Record<string, CollectionSpec> = {
  locations: {
    name: "locations",
    id: "pbc_1942858786",
    created: false,
    updated: false,
    fields: {
      name: text(true),
      type: select(["warehouse", "shop"]),
      address: text(),
      phone: text(),
      is_active: bool(),
    },
    read: "auth",
    create: "adminManager",
    update: "adminManager",
    delete: "admin",
    relations: {},
  },
  users: {
    name: "users",
    id: "_pb_users_auth_",
    created: true,
    updated: true,
    fields: {
      email: { kind: "email", required: true },
      emailVisibility: bool(),
      avatar: text(),
      name: text(),
      role: select(ROLE_VALUES, true),
      assigned_shop: relation("locations"),
      verified: bool(),
      password: { kind: "password" },
      passwordConfirm: { kind: "password" },
    },
    read: "adminManager",
    create: "adminManager",
    update: "adminManager",
    delete: "adminManager",
    relations: { assigned_shop: "locations" },
  },
  categories: {
    name: "categories",
    id: "pbc_3292755704",
    created: false,
    updated: false,
    fields: { name: text(true), description: text() },
    read: "auth",
    create: "stock",
    update: "adminManager",
    delete: "admin",
    relations: {},
  },
  products: {
    name: "products",
    id: "pbc_4092854851",
    created: true,
    updated: false,
    fields: {
      name: text(true),
      sku: text(true),
      barcode: text(),
      category: relation("categories"),
      unit: select(["piece", "kg", "litre", "box"]),
      cost_price: number(true),
      selling_price: number(true),
      tax_rate: number(),
      details: json(),
      image: { kind: "file" },
      is_active: bool(),
    },
    read: "auth",
    create: "stock",
    update: "stock",
    delete: "stock",
    relations: { category: "categories" },
  },
  stock: {
    name: "stock",
    id: "pbc_2154883211",
    created: false,
    updated: false,
    fields: {
      product: relation("products"),
      location: relation("locations"),
      quantity: number(true),
      low_stock_threshold: number(),
    },
    read: "auth",
    create: "stock",
    update: "adminManager",
    delete: "admin",
    relations: { product: "products", location: "locations" },
  },
  vendors: {
    name: "vendors",
    id: "pbc_3732325883",
    created: true,
    updated: false,
    fields: { name: text(true), phone: text(), address: text(), note: text() },
    read: "stock",
    create: "stock",
    update: "stock",
    delete: "admin",
    relations: {},
  },
  stock_batches: {
    name: "stock_batches",
    id: "pbc_16533633",
    created: true,
    updated: false,
    fields: {
      batch_number: text(true),
      vendor: relation("vendors"),
      location: relation("locations"),
      note: text(),
      item_count: number(true),
      total_quantity: number(true),
    },
    read: "stock",
    create: "stock",
    update: "admin",
    delete: "admin",
    relations: { vendor: "vendors", location: "locations" },
  },
  stock_movements: {
    name: "stock_movements",
    id: "pbc_3471998555",
    created: true,
    updated: false,
    fields: {
      product: relation("products"),
      location: relation("locations"),
      type: select(["purchase", "sale", "adjustment", "transfer_in", "transfer_out", "return"], true),
      quantity: number(true),
      reference: text(),
      note: text(),
      batch: relation("stock_batches"),
    },
    read: "stock",
    create: "stock",
    update: "admin",
    delete: "admin",
    relations: { product: "products", location: "locations", batch: "stock_batches" },
  },
  bills: {
    name: "bills",
    id: "pbc_3912360763",
    created: true,
    updated: false,
    fields: {
      bill_number: text(true),
      shop: relation("locations"),
      customer_name: text(),
      customer_phone: text(),
      items: json(),
      subtotal: number(true),
      tax_total: number(),
      discount: number(),
      grand_total: number(true),
      payment_method: select(["cash", "card", "upi", "credit"]),
      payment_status: select(["paid", "pending", "partial"]),
      created_by: relation("users"),
      notes: text(),
    },
    read: "billsOwn",
    create: "billsCreate",
    update: "adminManager",
    delete: "adminManager",
    relations: { shop: "locations", created_by: "users" },
  },
  bill_items: {
    name: "bill_items",
    id: "pbc_694062147",
    created: false,
    updated: false,
    fields: {
      bill: relation("bills"),
      product: relation("products"),
      product_name: text(true),
      quantity: number(true),
      unit_price: number(true),
      tax_rate: number(),
      discount_percent: number(),
      discount_amount: number(),
      line_total: number(true),
    },
    read: "auth",
    create: "billing",
    update: "admin",
    delete: "admin",
    relations: { bill: "bills", product: "products" },
  },
  bill_returns: {
    name: "bill_returns",
    id: "pbc_676150460",
    created: true,
    updated: false,
    fields: {
      bill: relation("bills"),
      shop: relation("locations"),
      payment_method: select(["cash", "card", "upi", "credit"]),
      refund_total: number(true),
      created_by: relation("users"),
      note: text(),
    },
    read: "auth",
    create: "billing",
    update: "admin",
    delete: "admin",
    relations: { bill: "bills", shop: "locations", created_by: "users" },
  },
  bill_return_items: {
    name: "bill_return_items",
    id: "pbc_3685039669",
    created: true,
    updated: false,
    fields: {
      bill_return: relation("bill_returns"),
      bill: relation("bills"),
      bill_item: relation("bill_items"),
      product: relation("products"),
      product_name: text(true),
      quantity: number(true),
      unit_price: number(true),
      tax_rate: number(),
      discount_percent: number(),
      discount_amount: number(),
      line_total: number(true),
      tax_amount: number(),
      refund_amount: number(true),
    },
    read: "auth",
    create: "billing",
    update: "admin",
    delete: "admin",
    relations: {
      bill_return: "bill_returns",
      bill: "bills",
      bill_item: "bill_items",
      product: "products",
    },
  },
  stock_transfers: {
    name: "stock_transfers",
    id: "pbc_1996173922",
    created: true,
    updated: false,
    fields: {
      transfer_number: text(true),
      from_location: relation("locations"),
      to_location: relation("locations"),
      status: select(["pending", "completed", "cancelled"], true),
      notes: text(),
      batch_ids: json(),
      created_by: relation("users"),
    },
    read: "adminManager",
    create: "adminManager",
    update: "admin",
    delete: "admin",
    relations: {
      from_location: "locations",
      to_location: "locations",
      created_by: "users",
    },
  },
  stock_transfer_items: {
    name: "stock_transfer_items",
    id: "pbc_3897850438",
    created: false,
    updated: false,
    fields: {
      transfer: relation("stock_transfers"),
      product: relation("products"),
      product_name: text(true),
      quantity: number(true),
      note: text(),
    },
    read: "adminManager",
    create: "adminManager",
    update: "admin",
    delete: "admin",
    relations: { transfer: "stock_transfers", product: "products" },
  },
  system_logs: {
    name: "system_logs",
    id: "pbc_296900318",
    created: true,
    updated: false,
    fields: {
      level: select(["INFO", "WARNING", "ERROR"], true),
      message: text(true),
      status_code: number(),
      details: text(),
      source: select(["billing", "stock", "auth", "system"]),
      user_id: text(),
    },
    read: "admin",
    create: "auth",
    update: "none",
    delete: "admin",
    relations: {},
  },
  print_settings: {
    name: "print_settings",
    id: "pbc_2749385108",
    created: false,
    updated: false,
    fields: {
      shop_name: text(),
      shop_address: text(),
      shop_phone: text(),
      gst_number: text(),
      receipt_footer: text(),
      show_customer_info: bool(),
      show_tax_breakdown: bool(),
      barcode_show_sku: bool(),
      barcode_show_price: bool(),
      receipt_printer: text(),
      label_printer: text(),
      label_template: text(),
      logo: { kind: "file" },
    },
    read: "auth",
    create: "adminManager",
    update: "adminManager",
    delete: "admin",
    relations: {},
  },
};

export const COLLECTION_BY_ID: Record<string, string> = Object.fromEntries(
  Object.values(COLLECTIONS).map((spec) => [spec.id, spec.name]),
);

export function rolesFor(rule: WriteRule): readonly string[] | null {
  switch (rule) {
    case "none":
      return [];
    case "auth":
      return ["admin", "manager", "pos", "stock_entry"];
    case "admin":
      return ["admin"];
    case "adminManager":
      return ["admin", "manager"];
    case "stock":
      return ["admin", "manager", "stock_entry"];
    case "billing":
      return ["admin", "manager", "pos"];
    case "billsCreate":
      return ["admin", "manager", "pos"];
  }
}
