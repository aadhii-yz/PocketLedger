-- Initial PocketLedger schema, derived from backend/pb_schema.json and the
-- physical schema of the 2026-11-22 snapshot (temp/testDB/data.db).
--
-- Storage representation stays PocketBase-compatible: UTC text timestamps,
-- 15-char ids, booleans as INTEGER 0/1, JSON columns as TEXT.

CREATE TABLE locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  tokenKey TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  emailVisibility INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  assigned_shop TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now')),
  updated TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_email__pb_users_auth_ ON users (email) WHERE email != '';
CREATE UNIQUE INDEX idx_tokenKey__pb_users_auth_ ON users (tokenKey);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  cost_price NUMERIC NOT NULL DEFAULT 0,
  selling_price NUMERIC NOT NULL DEFAULT 0,
  tax_rate NUMERIC NOT NULL DEFAULT 0,
  details JSON DEFAULT NULL,
  image TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_products_sku ON products (sku);
CREATE UNIQUE INDEX idx_products_barcode ON products (barcode) WHERE barcode != '';

CREATE TABLE stock (
  id TEXT PRIMARY KEY,
  product TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  low_stock_threshold NUMERIC NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_stock_product_location ON stock (product, location);

CREATE TABLE vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);

CREATE TABLE stock_batches (
  id TEXT PRIMARY KEY,
  batch_number TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  item_count NUMERIC NOT NULL DEFAULT 0,
  total_quantity NUMERIC NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_batches_number ON stock_batches (batch_number);
CREATE INDEX idx_batches_location_created ON stock_batches (location, created DESC);

CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY,
  product TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0,
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  batch TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE INDEX idx_movements_product_location ON stock_movements (product, location DESC);

CREATE TABLE bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT NOT NULL DEFAULT '',
  shop TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  items JSON DEFAULT NULL,
  subtotal NUMERIC NOT NULL DEFAULT 0,
  tax_total NUMERIC NOT NULL DEFAULT 0,
  discount NUMERIC NOT NULL DEFAULT 0,
  grand_total NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE INDEX idx_bills_shop_created ON bills (shop, created DESC);
CREATE UNIQUE INDEX idx_bills_number ON bills (bill_number);

CREATE TABLE bill_items (
  id TEXT PRIMARY KEY,
  bill TEXT NOT NULL DEFAULT '',
  product TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0,
  unit_price NUMERIC NOT NULL DEFAULT 0,
  tax_rate NUMERIC NOT NULL DEFAULT 0,
  discount_percent NUMERIC NOT NULL DEFAULT 0,
  discount_amount NUMERIC NOT NULL DEFAULT 0,
  line_total NUMERIC NOT NULL DEFAULT 0
);

CREATE TABLE bill_returns (
  id TEXT PRIMARY KEY,
  bill TEXT NOT NULL DEFAULT '',
  shop TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT '',
  refund_total NUMERIC NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE INDEX idx_bill_returns_created ON bill_returns (created DESC);

CREATE TABLE bill_return_items (
  id TEXT PRIMARY KEY,
  bill_return TEXT NOT NULL DEFAULT '',
  bill TEXT NOT NULL DEFAULT '',
  bill_item TEXT NOT NULL DEFAULT '',
  product TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0,
  unit_price NUMERIC NOT NULL DEFAULT 0,
  tax_rate NUMERIC NOT NULL DEFAULT 0,
  discount_percent NUMERIC NOT NULL DEFAULT 0,
  discount_amount NUMERIC NOT NULL DEFAULT 0,
  line_total NUMERIC NOT NULL DEFAULT 0,
  tax_amount NUMERIC NOT NULL DEFAULT 0,
  refund_amount NUMERIC NOT NULL DEFAULT 0,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE INDEX idx_bill_return_items_bill ON bill_return_items (bill);

CREATE TABLE system_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  status_code NUMERIC NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE INDEX idx_logs_created ON system_logs (created DESC);

CREATE TABLE stock_transfers (
  id TEXT PRIMARY KEY,
  transfer_number TEXT NOT NULL DEFAULT '',
  from_location TEXT NOT NULL DEFAULT '',
  to_location TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  batch_ids JSON NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX idx_transfers_number ON stock_transfers (transfer_number);

CREATE TABLE stock_transfer_items (
  id TEXT PRIMARY KEY,
  transfer TEXT NOT NULL DEFAULT '',
  product TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL DEFAULT '',
  quantity NUMERIC NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE print_settings (
  id TEXT PRIMARY KEY,
  shop_name TEXT NOT NULL DEFAULT '',
  shop_address TEXT NOT NULL DEFAULT '',
  shop_phone TEXT NOT NULL DEFAULT '',
  gst_number TEXT NOT NULL DEFAULT '',
  receipt_footer TEXT NOT NULL DEFAULT '',
  show_customer_info INTEGER NOT NULL DEFAULT 0,
  show_tax_breakdown INTEGER NOT NULL DEFAULT 0,
  barcode_show_sku INTEGER NOT NULL DEFAULT 0,
  barcode_show_price INTEGER NOT NULL DEFAULT 0,
  receipt_printer TEXT NOT NULL DEFAULT '',
  label_printer TEXT NOT NULL DEFAULT '',
  label_template TEXT NOT NULL DEFAULT '',
  logo TEXT NOT NULL DEFAULT ''
);

-- D4: the only real PocketBase file is print_settings.logo.
CREATE TABLE files (
  collection TEXT NOT NULL,
  record TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  data BLOB NOT NULL,
  created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%fZ', 'now')),
  PRIMARY KEY (collection, record, filename)
);

-- Import staging survives Durable Object eviction between chunk uploads. It is
-- cleared inside the import transaction.
CREATE TABLE _import_rows (
  table_name TEXT NOT NULL,
  seq INTEGER NOT NULL,
  row_json TEXT NOT NULL,
  PRIMARY KEY (table_name, seq)
);

CREATE TABLE _import_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
