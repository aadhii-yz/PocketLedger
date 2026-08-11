package services

import (
	"fmt"
	"strings"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

type DashboardStats struct {
	TodayRevenue   float64       `json:"today_revenue"`
	WeekRevenue    float64       `json:"week_revenue"`
	MonthRevenue   float64       `json:"month_revenue"`
	TopProducts    []TopProduct  `json:"top_products"`
	PaymentMethods []PaymentStat `json:"payment_methods"`
}

type TopProduct struct {
	ProductID   string  `json:"product_id"   db:"product_id"`
	ProductName string  `json:"product_name" db:"product_name"`
	TotalQty    float64 `json:"total_qty"    db:"total_qty"`
	TotalRev    float64 `json:"total_rev"    db:"total_rev"`
}

type PaymentStat struct {
	Method string  `json:"method" db:"payment_method"`
	Total  float64 `json:"total"  db:"total"`
	Count  int     `json:"count"  db:"count"`
}

type LowStockItem struct {
	ProductID   string  `json:"product_id"          db:"product_id"`
	ProductName string  `json:"product_name"        db:"product_name"`
	Quantity    float64 `json:"quantity"            db:"quantity"`
	Threshold   float64 `json:"low_stock_threshold" db:"low_stock_threshold"`
}

type revenueResult struct {
	Total float64 `db:"total"`
}

// GetDashboard returns revenue stats and top products.
// When shopId is non-empty, all metrics are scoped to that shop only.
// Revenue figures are net of returns: refunds recorded in bill_returns are
// subtracted in the period they occur (bill_returns.created), so a return
// made today reduces today's revenue for the bill's shop.
func GetDashboard(app core.App, shopId string) (*DashboardStats, error) {
	db := app.DB()
	stats := &DashboardStats{}

	revenueQueries := []struct {
		dest      *float64
		dateWhere string
	}{
		{&stats.TodayRevenue, "DATE(created) = DATE('now')"},
		{&stats.WeekRevenue, "created >= DATE('now', '-7 days')"},
		{&stats.MonthRevenue, "strftime('%Y-%m', created) = strftime('%Y-%m', 'now')"},
	}
	for _, q := range revenueQueries {
		var r revenueResult
		billsCond := fmt.Sprintf("b.payment_status = 'paid' AND %s",
			strings.ReplaceAll(q.dateWhere, "created", "b.created"))
		returnsCond := strings.ReplaceAll(q.dateWhere, "created", "br.created")
		params := dbx.Params{}
		if shopId != "" {
			billsCond += " AND b.shop = {:shop}"
			returnsCond += " AND br.shop = {:shop}"
			params["shop"] = shopId
		}
		if err := db.NewQuery(fmt.Sprintf(`
			SELECT
				COALESCE((SELECT SUM(b.grand_total) FROM bills b WHERE %s), 0)
				- COALESCE((SELECT SUM(br.refund_total) FROM bill_returns br WHERE %s), 0)
				AS total
		`, billsCond, returnsCond)).Bind(params).One(&r); err != nil {
			return nil, err
		}
		*q.dest = r.Total
	}

	topProductsParams := dbx.Params{}
	shopJoin := ""
	returnShopJoin := ""
	if shopId != "" {
		shopJoin = "AND b.shop = {:shop}"
		returnShopJoin = "AND rb.shop = {:shop}"
		topProductsParams["shop"] = shopId
	}
	if err := db.NewQuery(fmt.Sprintf(`
		SELECT
			bi.product        AS product_id,
			bi.product_name,
			SUM(bi.quantity) - COALESCE((
				SELECT SUM(ri.quantity)
				FROM bill_return_items ri
				JOIN bills rb ON rb.id = ri.bill
				WHERE ri.product = bi.product
				  %s
				  AND strftime('%%Y-%%m', ri.created) = strftime('%%Y-%%m', 'now')
			), 0) AS total_qty,
			SUM(bi.line_total) - COALESCE((
				SELECT SUM(ri.line_total)
				FROM bill_return_items ri
				JOIN bills rb ON rb.id = ri.bill
				WHERE ri.product = bi.product
				  %s
				  AND strftime('%%Y-%%m', ri.created) = strftime('%%Y-%%m', 'now')
			), 0) AS total_rev
		FROM bill_items bi
		JOIN bills b ON b.id = bi.bill
		WHERE b.payment_status = 'paid'
		  %s
		  AND strftime('%%Y-%%m', b.created) = strftime('%%Y-%%m', 'now')
		GROUP BY bi.product, bi.product_name
		ORDER BY total_rev DESC
		LIMIT 10
	`, returnShopJoin, returnShopJoin, shopJoin)).Bind(topProductsParams).All(&stats.TopProducts); err != nil {
		return nil, err
	}

	paymentParams := dbx.Params{}
	shopFilter := ""
	returnsShopFilter := ""
	if shopId != "" {
		shopFilter = "AND b.shop = {:shop}"
		returnsShopFilter = "AND br.shop = {:shop}"
		paymentParams["shop"] = shopId
	}
	if err := db.NewQuery(fmt.Sprintf(`
		SELECT
			b.payment_method,
			COALESCE(SUM(b.grand_total), 0) - COALESCE((
				SELECT SUM(br.refund_total)
				FROM bill_returns br
				WHERE br.payment_method = b.payment_method
				  %s
				  AND strftime('%%Y-%%m', br.created) = strftime('%%Y-%%m', 'now')
			), 0) AS total,
			COUNT(*) AS count
		FROM bills b
		WHERE b.payment_status = 'paid'
		  %s
		  AND strftime('%%Y-%%m', b.created) = strftime('%%Y-%%m', 'now')
		GROUP BY b.payment_method
	`, returnsShopFilter, shopFilter)).Bind(paymentParams).All(&stats.PaymentMethods); err != nil {
		return nil, err
	}

	return stats, nil
}

// GetLowStock returns products at or below their low_stock_threshold.
// When locationId is non-empty, results are scoped to that location only.
func GetLowStock(app core.App, locationId string) ([]LowStockItem, error) {
	var items []LowStockItem

	locationFilter := ""
	params := dbx.Params{}
	if locationId != "" {
		locationFilter = "AND s.location = {:location}"
		params["location"] = locationId
	}

	err := app.DB().NewQuery(fmt.Sprintf(`
		SELECT
			s.product       AS product_id,
			p.name          AS product_name,
			s.quantity,
			s.low_stock_threshold
		FROM stock s
		JOIN products p ON p.id = s.product
		WHERE s.low_stock_threshold > 0
		  AND s.quantity <= s.low_stock_threshold
		  AND p.is_active = 1
		  %s
		ORDER BY (s.quantity - s.low_stock_threshold) ASC
	`, locationFilter)).Bind(params).All(&items)
	return items, err
}

func NextBillNumber(app core.App) (string, error) {
	type maxResult struct {
		Max int `db:"max"`
	}
	var r maxResult
	if err := app.DB().
		NewQuery("SELECT COALESCE(MAX(CAST(SUBSTR(bill_number, 5) AS INTEGER)), 0) AS max FROM bills").
		One(&r); err != nil {
		return "", err
	}
	return fmt.Sprintf("INV-%04d", r.Max+1), nil
}

func NextTransferNumber(app core.App) (string, error) {
	type maxResult struct {
		Max int `db:"max"`
	}
	var r maxResult
	if err := app.DB().
		NewQuery("SELECT COALESCE(MAX(CAST(SUBSTR(transfer_number, 5) AS INTEGER)), 0) AS max FROM stock_transfers").
		One(&r); err != nil {
		return "", err
	}
	return fmt.Sprintf("TRF-%04d", r.Max+1), nil
}
