import { all, one } from "./util";

export interface DashboardStats {
  today_revenue: number;
  week_revenue: number;
  month_revenue: number;
  top_products: {
    product_id: string;
    product_name: string;
    total_qty: number;
    total_rev: number;
  }[];
  payment_methods: { method: string; total: number; count: number }[];
}

export function dashboard(sql: SqlStorage, shopId: string): DashboardStats {
  const periods = [
    { key: "today_revenue", where: "DATE(created) = DATE('now')" },
    { key: "week_revenue", where: "created >= DATE('now', '-7 days')" },
    { key: "month_revenue", where: "strftime('%Y-%m', created) = strftime('%Y-%m', 'now')" },
  ] as const;
  const result: DashboardStats = {
    today_revenue: 0,
    week_revenue: 0,
    month_revenue: 0,
    top_products: [],
    payment_methods: [],
  };
  for (const period of periods) {
    const billsWhere = period.where.replaceAll("created", "b.created");
    const returnsWhere = period.where.replaceAll("created", "br.created");
    const params: SqlStorageValue[] = [];
    let billsShop = "";
    let returnsShop = "";
    if (shopId) {
      billsShop = " AND b.shop = ?";
      returnsShop = " AND br.shop = ?";
      params.push(shopId, shopId);
    }
    const row = one<{ total: number }>(
      sql,
      `SELECT
         COALESCE((SELECT SUM(b.grand_total) FROM bills b WHERE b.payment_status = 'paid' AND ${billsWhere}${billsShop}), 0)
         - COALESCE((SELECT SUM(br.refund_total) FROM bill_returns br WHERE ${returnsWhere}${returnsShop}), 0)
         AS total`,
      ...params,
    );
    result[period.key] = Number(row?.total ?? 0);
  }

  const topParams: SqlStorageValue[] = [];
  let shopJoin = "";
  let returnShopJoin = "";
  if (shopId) {
    shopJoin = "AND b.shop = ?";
    returnShopJoin = "AND rb.shop = ?";
    topParams.push(shopId, shopId, shopId);
  }
  result.top_products = all<{
    product_id: string;
    product_name: string;
    total_qty: number;
    total_rev: number;
  }>(
    sql,
    `SELECT
       bi.product AS product_id,
       bi.product_name,
       SUM(bi.quantity) - COALESCE((
         SELECT SUM(ri.quantity)
         FROM bill_return_items ri JOIN bills rb ON rb.id = ri.bill
         WHERE ri.product = bi.product ${returnShopJoin}
           AND strftime('%Y-%m', ri.created) = strftime('%Y-%m', 'now')
       ), 0) AS total_qty,
       SUM(bi.line_total) - COALESCE((
         SELECT SUM(ri.line_total)
         FROM bill_return_items ri JOIN bills rb ON rb.id = ri.bill
         WHERE ri.product = bi.product ${returnShopJoin}
           AND strftime('%Y-%m', ri.created) = strftime('%Y-%m', 'now')
       ), 0) AS total_rev
     FROM bill_items bi JOIN bills b ON b.id = bi.bill
     WHERE b.payment_status = 'paid' ${shopJoin}
       AND strftime('%Y-%m', b.created) = strftime('%Y-%m', 'now')
     GROUP BY bi.product, bi.product_name
     ORDER BY total_rev DESC
     LIMIT 10`,
    ...topParams,
  ).map((row) => ({
    product_id: row.product_id,
    product_name: row.product_name,
    total_qty: Number(row.total_qty),
    total_rev: Number(row.total_rev),
  }));

  const paymentParams: SqlStorageValue[] = [];
  let shopFilter = "";
  let returnsShopFilter = "";
  if (shopId) {
    shopFilter = "AND b.shop = ?";
    returnsShopFilter = "AND br.shop = ?";
    paymentParams.push(shopId, shopId);
  }
  result.payment_methods = all<{ method: string; total: number; count: number }>(
    sql,
    `SELECT
       b.payment_method AS method,
       COALESCE(SUM(b.grand_total), 0) - COALESCE((
         SELECT SUM(br.refund_total)
         FROM bill_returns br
         WHERE br.payment_method = b.payment_method ${returnsShopFilter}
           AND strftime('%Y-%m', br.created) = strftime('%Y-%m', 'now')
       ), 0) AS total,
       COUNT(*) AS count
     FROM bills b
     WHERE b.payment_status = 'paid' ${shopFilter}
       AND strftime('%Y-%m', b.created) = strftime('%Y-%m', 'now')
     GROUP BY b.payment_method`,
    ...paymentParams,
  ).map((row) => ({ method: row.method, total: Number(row.total), count: Number(row.count) }));
  return result;
}
