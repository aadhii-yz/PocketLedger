/** Shapes the contract suite reads. Only contract-consumed fields are declared. */

export interface PbRecord {
  id: string;
  collectionId?: string;
  collectionName?: string;
  created?: string;
  updated?: string;
  [field: string]: unknown;
}

export interface UserRecord extends PbRecord {
  email: string;
  name: string;
  role: string;
  assigned_shop: string;
  verified: boolean;
}

export interface LocationRecord extends PbRecord {
  name: string;
  type: string;
  address?: string;
  phone?: string;
  is_active?: boolean;
}

export interface CategoryRecord extends PbRecord {
  name: string;
  description?: string;
}

export interface ProductRecord extends PbRecord {
  name: string;
  sku: string;
  barcode: string;
  category: string;
  cost_price: number;
  selling_price: number;
  tax_rate: number;
  details: Record<string, string>;
  is_active: boolean;
  unit?: string;
  expand?: { category?: CategoryRecord };
}

export interface StockRecord extends PbRecord {
  product: string;
  location: string;
  quantity: number;
  low_stock_threshold: number;
  expand?: {
    product?: ProductRecord;
    location?: LocationRecord;
  };
}

export interface VendorRecord extends PbRecord {
  name: string;
  phone: string;
  address: string;
  note: string;
}

export interface BillRecord extends PbRecord {
  bill_number: string;
  shop: string;
  customer_name: string;
  customer_phone: string;
  items: unknown[];
  subtotal: number;
  tax_total: number;
  discount: number;
  grand_total: number;
  payment_method: string;
  payment_status: string;
  notes: string;
  created_by: string;
  expand?: { shop?: LocationRecord };
}

export interface BillItemRecord extends PbRecord {
  bill: string;
  product: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
  discount_percent: number;
  discount_amount: number;
  line_total: number;
}

export interface BillReturnRecord extends PbRecord {
  bill: string;
  shop: string;
  payment_method: string;
  refund_total: number;
  note: string;
}

export interface BillReturnItemRecord extends PbRecord {
  bill: string;
  bill_item: string;
  bill_return: string;
  product: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
  discount_percent: number;
  discount_amount: number;
  line_total: number;
  tax_amount: number;
  refund_amount: number;
}

export interface StockMovementRecord extends PbRecord {
  product: string;
  location: string;
  type: string;
  quantity: number;
  reference: string;
  note: string;
  batch: string;
}

export interface PrintSettingsRecord extends PbRecord {
  shop_name: string;
  shop_address: string;
  shop_phone: string;
  gst_number: string;
  receipt_footer: string;
  show_customer_info: boolean;
  show_tax_breakdown: boolean;
  barcode_show_sku: boolean;
  barcode_show_price: boolean;
  receipt_printer: string;
  label_printer: string;
  label_template: string;
  logo: string;
}

export interface SystemLogRecord extends PbRecord {
  level: string;
  message: string;
  status_code: number;
  details: string;
  source: string;
  user_id: string;
}

export interface BatchSummary {
  id: string;
  batch_number: string;
  vendor: string;
  vendor_name: string;
  location: string;
  location_name: string;
  note: string;
  item_count: number;
  total_quantity: number;
  created: string;
}

export interface BatchDetail extends BatchSummary {
  items: {
    product_id: string;
    product_name: string;
    sku: string;
    quantity: number;
    created: string;
  }[];
}

export interface TransferSummary {
  id: string;
  transfer_number: string;
  from_location: string;
  from_location_name: string;
  to_location: string;
  to_location_name: string;
  status: string;
  notes: string;
  batch_ids: string[];
  batch_numbers: string[];
  item_count: number;
  created_by: string;
  created: string;
}

export interface TransferDetail extends Omit<TransferSummary, "item_count"> {
  items: {
    product_id: string;
    product_name: string;
    sku: string;
    selling_price: number;
    quantity: number;
    note: string;
  }[];
}

export interface LowStockItem {
  product_id: string;
  product_name: string;
  quantity: number;
  low_stock_threshold: number;
}

export interface StockMovementView {
  id: string;
  type: string;
  quantity: number;
  location: string;
  location_name: string;
  reference: string;
  note: string;
  created: string;
}

export interface DashboardStats {
  today_revenue: number;
  week_revenue: number;
  month_revenue: number;
  top_products: { product_id: string; product_name: string; total_qty: number; total_rev: number }[];
  payment_methods: { method: string; total: number; count: number }[];
}

export interface ErrorBody {
  status?: number;
  message?: string;
  data?: Record<string, unknown>;
}

export function isErrorBody(value: unknown): value is ErrorBody {
  return typeof value === "object" && value !== null;
}
