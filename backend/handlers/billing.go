package handlers

import (
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/aadhii-yz/PocketLedger/backend/services"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

type CartItem struct {
	ProductID       string  `json:"product_id"`
	Quantity        float64 `json:"quantity"`
	UnitPrice       float64 `json:"unit_price"`
	TaxRate         float64 `json:"tax_rate"`
	DiscountPercent float64 `json:"discount_percent"`
}

type CreateBillRequest struct {
	ShopID        string     `json:"shop_id"`
	CustomerName  string     `json:"customer_name"`
	CustomerPhone string     `json:"customer_phone"`
	Items         []CartItem `json:"items"`
	Discount      float64    `json:"discount"`
	PaymentMethod string     `json:"payment_method"`
	PaymentStatus string     `json:"payment_status"`
	Notes         string     `json:"notes"`
}

// CreateBill atomically creates a bill, bill_items, deducts shop stock and logs movements.
// Everything runs in a single SQLite transaction — if stock is insufficient the entire bill rolls back.
func CreateBill(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req CreateBillRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if len(req.Items) == 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "cart is empty"})
		}
		for _, item := range req.Items {
			if item.ProductID == "" {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "each item requires a product_id"})
			}
			if item.Quantity <= 0 || math.IsNaN(item.Quantity) || math.IsInf(item.Quantity, 0) {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "item quantity must be a positive number"})
			}
			if item.UnitPrice < 0 || math.IsNaN(item.UnitPrice) || math.IsInf(item.UnitPrice, 0) {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "item unit_price must be a non-negative number"})
			}
			if item.DiscountPercent < 0 || item.DiscountPercent > 100 || math.IsNaN(item.DiscountPercent) || math.IsInf(item.DiscountPercent, 0) {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "item discount_percent must be between 0 and 100"})
			}
		}

		// Resolve shop: explicit shop_id → fallback to the POS user's assigned_shop.
		shopId := req.ShopID
		if shopId == "" {
			shopId = e.Auth.GetString("assigned_shop")
		}
		if shopId == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{
				"message": "shop_id is required (or assign a shop to this user account)",
			})
		}

		if req.Discount < 0 {
			req.Discount = 0
		}

		var billId, billNumber string
		var grandTotal float64
		var err error

		// Retry loop: handles bill_number unique-constraint collisions under concurrency.
		maxRetries := 5
		for retry := 0; retry < maxRetries; retry++ {
			err = app.RunInTransaction(func(txApp core.App) error {
				num, err := services.NextBillNumber(txApp)
				if err != nil {
					return err
				}
				billNumber = num

				var subtotal, taxTotal, lineDiscountTotal float64
				for _, item := range req.Items {
					line := item.Quantity * item.UnitPrice
					subtotal += line
					lineDiscount := line * (item.DiscountPercent / 100)
					lineDiscountTotal += lineDiscount
					// Tax is levied on the discounted amount.
					taxTotal += (line - lineDiscount) * (item.TaxRate / 100)
				}
				discount := lineDiscountTotal + req.Discount
				grandTotal = subtotal + taxTotal - discount
				if grandTotal < 0 {
					grandTotal = 0
				}

				billsCol, err := txApp.FindCollectionByNameOrId("bills")
				if err != nil {
					return err
				}
				bill := core.NewRecord(billsCol)
				bill.Set("bill_number", billNumber)
				bill.Set("shop", shopId)
				bill.Set("customer_name", req.CustomerName)
				bill.Set("customer_phone", req.CustomerPhone)
				bill.Set("items", req.Items)
				bill.Set("subtotal", subtotal)
				bill.Set("tax_total", taxTotal)
				bill.Set("discount", discount)
				bill.Set("grand_total", grandTotal)
				bill.Set("payment_method", req.PaymentMethod)
				bill.Set("payment_status", req.PaymentStatus)
				bill.Set("created_by", e.Auth.Id)
				bill.Set("notes", req.Notes)
				if err := txApp.Save(bill); err != nil {
					return err
				}
				billId = bill.Id

				billItemsCol, err := txApp.FindCollectionByNameOrId("bill_items")
				if err != nil {
					return err
				}
				movementsCol, err := txApp.FindCollectionByNameOrId("stock_movements")
				if err != nil {
					return err
				}

				for _, item := range req.Items {
					product, err := txApp.FindRecordById("products", item.ProductID)
					if err != nil {
						return fmt.Errorf("product %s not found: %w", item.ProductID, err)
					}

					// Bill item (price snapshot). line_total is the discounted,
					// pre-tax amount so product revenue stats reflect discounts.
					lineTotal := item.Quantity * item.UnitPrice
					lineDiscount := lineTotal * (item.DiscountPercent / 100)
					bi := core.NewRecord(billItemsCol)
					bi.Set("bill", billId)
					bi.Set("product", product.Id)
					bi.Set("product_name", product.GetString("name"))
					bi.Set("quantity", item.Quantity)
					bi.Set("unit_price", item.UnitPrice)
					bi.Set("tax_rate", item.TaxRate)
					bi.Set("discount_percent", item.DiscountPercent)
					bi.Set("discount_amount", lineDiscount)
					bi.Set("line_total", lineTotal-lineDiscount)
					if err := txApp.Save(bi); err != nil {
						return err
					}

					// Atomic stock deduction — scoped to this shop only.
					result, err := txApp.DB().NewQuery(`
					UPDATE stock
					SET quantity = quantity - {:delta}
					WHERE product = {:product} AND location = {:location}
					  AND quantity - {:delta} >= 0
				`).Bind(dbx.Params{
						"delta":    item.Quantity,
						"product":  product.Id,
						"location": shopId,
					}).Execute()
					if err != nil {
						return err
					}
					rowsAffected, _ := result.RowsAffected()
					if rowsAffected == 0 {
						// Check if row exists at all.
						var count int
						txApp.DB().NewQuery("SELECT COUNT(*) FROM stock WHERE product = {:p} AND location = {:l}").
							Bind(dbx.Params{"p": product.Id, "l": shopId}).Row(&count)
						if count == 0 {
							return fmt.Errorf("no stock record for %q at this shop — add stock first", product.GetString("name"))
						}
						return fmt.Errorf("insufficient stock for %q at this shop", product.GetString("name"))
					}

					// Stock movement log.
					mv := core.NewRecord(movementsCol)
					mv.Set("product", product.Id)
					mv.Set("location", shopId)
					mv.Set("type", "sale")
					mv.Set("quantity", -item.Quantity)
					mv.Set("reference", billNumber)
					mv.Set("note", fmt.Sprintf("Sale — %s @ %s", billNumber, time.Now().Format("2006-01-02 15:04")))
					if err := txApp.Save(mv); err != nil {
						return err
					}
				}

				if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
					logRec := core.NewRecord(logsCol)
					logRec.Set("level", "INFO")
					logRec.Set("message", fmt.Sprintf("POST /api/custom/bills/create — %s via %s", billNumber, req.PaymentMethod))
					logRec.Set("status_code", 201)
					logRec.Set("details", fmt.Sprintf("Shop: %s | Grand Total: %.2f | Customer: %s | Status: %s",
						shopId, grandTotal, req.CustomerName, req.PaymentStatus))
					logRec.Set("source", "billing")
					logRec.Set("user_id", e.Auth.Id)
					_ = txApp.Save(logRec)
				}

				return nil
			})

			if err == nil {
				break // success
			}
			// Retry on bill_number unique constraint collision.
			if strings.Contains(err.Error(), "idx_bills_number") || strings.Contains(err.Error(), "UNIQUE constraint") {
				continue
			}
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": "failed to generate unique bill number, please retry"})
		}
		return e.JSON(http.StatusCreated, map[string]any{
			"bill_id":     billId,
			"bill_number": billNumber,
			"grand_total": grandTotal,
		})
	}
}

// DeleteBill atomically reverses a bill: restores stock, removes bill_items,
// logs a reversal movement, then deletes the bill.
func DeleteBill(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")

		bill, err := app.FindRecordById("bills", id)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "bill not found"})
		}

		shopId := bill.GetString("shop")
		billNumber := bill.GetString("bill_number")

		err = app.RunInTransaction(func(txApp core.App) error {
			// Load bill_items.
			items, err := txApp.FindRecordsByFilter(
				"bill_items",
				"bill = {:bill}",
				"", 0, 0,
				dbx.Params{"bill": id},
			)
			if err != nil {
				return fmt.Errorf("failed to load bill items: %w", err)
			}

			// Restore stock for each item.
			for _, item := range items {
				productId := item.GetString("product")
				productName := item.GetString("product_name")
				qty := item.GetFloat("quantity")

				result, err := txApp.DB().NewQuery(`
					UPDATE stock
					SET quantity = quantity + {:qty}
					WHERE product = {:product} AND location = {:location}
				`).Bind(dbx.Params{
					"qty":      qty,
					"product":  productId,
					"location": shopId,
				}).Execute()
				if err != nil {
					return fmt.Errorf("failed to restore stock for %q: %w", productName, err)
				}
				rowsAffected, _ := result.RowsAffected()
				if rowsAffected == 0 {
					// Stock record may have been deleted — re-insert.
					stockCol, cerr := txApp.FindCollectionByNameOrId("stock")
					if cerr != nil {
						return cerr
					}
					sr := core.NewRecord(stockCol)
					sr.Set("product", productId)
					sr.Set("location", shopId)
					sr.Set("quantity", qty)
					if err := txApp.Save(sr); err != nil {
						return fmt.Errorf("failed to create stock record for %q: %w", productName, err)
					}
				}

				// Log reversal movement.
				movCol, merr := txApp.FindCollectionByNameOrId("stock_movements")
				if merr != nil {
					return merr
				}
				mv := core.NewRecord(movCol)
				mv.Set("product", productId)
				mv.Set("location", shopId)
				mv.Set("type", "adjustment")
				mv.Set("quantity", qty)
				mv.Set("reference", billNumber)
				mv.Set("note", fmt.Sprintf("Bill deleted — %s", billNumber))
				if err := txApp.Save(mv); err != nil {
					return fmt.Errorf("failed to log reversal movement for %q: %w", productName, err)
				}

				// Delete the bill_item.
				if err := txApp.Delete(item); err != nil {
					return fmt.Errorf("failed to delete bill item for %q: %w", productName, err)
				}
			}

			// Delete the original sale stock_movements for this bill.
			if _, err := txApp.DB().NewQuery(`
				DELETE FROM stock_movements
				WHERE reference = {:ref} AND type = 'sale'
			`).Bind(dbx.Params{"ref": billNumber}).Execute(); err != nil {
				return fmt.Errorf("failed to clean up stock movements: %w", err)
			}

			// Delete the bill.
			if err := txApp.Delete(bill); err != nil {
				return fmt.Errorf("failed to delete bill: %w", err)
			}

			// Log the operation.
			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/bills/delete — %s deleted by %s", billNumber, e.Auth.Id))
				logRec.Set("status_code", 200)
				logRec.Set("source", "billing")
				logRec.Set("user_id", e.Auth.Id)
				_ = txApp.Save(logRec)
			}

			return nil
		})

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"status": "deleted"})
	}
}

type ReturnItemRequest struct {
	BillItemID string  `json:"bill_item_id"`
	Quantity   float64 `json:"quantity"`
}

type ReturnBillRequest struct {
	BillID string              `json:"bill_id"`
	Note   string              `json:"note"`
	Items  []ReturnItemRequest `json:"items"`
}

// ReturnBill partially or fully returns a paid bill: restores stock to the
// bill's shop, logs a 'return' stock movement per product, and records the
// refund in bill_returns/bill_return_items so revenue stats can subtract it.
// Runs in a single transaction — any validation failure rolls everything back.
func ReturnBill(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req ReturnBillRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if req.BillID == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "bill_id is required"})
		}
		if len(req.Items) == 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "select at least one item to return"})
		}
		for _, item := range req.Items {
			if item.BillItemID == "" {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "each item requires a bill_item_id"})
			}
			if item.Quantity <= 0 || math.IsNaN(item.Quantity) || math.IsInf(item.Quantity, 0) {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "return quantity must be a positive number"})
			}
		}

		bill, err := app.FindRecordById("bills", req.BillID)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "bill not found"})
		}

		shopId := bill.GetString("shop")
		billNumber := bill.GetString("bill_number")

		// POS users may only return bills from their assigned shop.
		if e.Auth.GetString("role") == "pos" && shopId != e.Auth.GetString("assigned_shop") {
			return e.JSON(http.StatusForbidden, map[string]string{"message": "you can only return bills from your assigned shop"})
		}

		if bill.GetString("payment_status") != "paid" {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": "only paid bills can be returned"})
		}

		var returnId string
		var refundTotal float64
		err = app.RunInTransaction(func(txApp core.App) error {
			items, err := txApp.FindRecordsByFilter(
				"bill_items",
				"bill = {:bill}",
				"", 0, 0,
				dbx.Params{"bill": req.BillID},
			)
			if err != nil {
				return fmt.Errorf("failed to load bill items: %w", err)
			}
			itemById := make(map[string]*core.Record, len(items))
			var lineDiscountTotal float64
			for _, it := range items {
				itemById[it.Id] = it
				lineDiscountTotal += it.GetFloat("discount_amount")
			}

			// Validate each requested line against the bill and the quantity
			// already returned for it, and build the refund breakdown.
			type returnLine struct {
				item      *core.Record
				quantity  float64
				lineTotal float64
				taxAmount float64
			}
			seen := make(map[string]bool, len(req.Items))
			var lines []returnLine
			var returnedGross float64
			for _, ri := range req.Items {
				if seen[ri.BillItemID] {
					return fmt.Errorf("bill item %s listed more than once", ri.BillItemID)
				}
				seen[ri.BillItemID] = true

				it, ok := itemById[ri.BillItemID]
				if !ok {
					return fmt.Errorf("bill item %s does not belong to this bill", ri.BillItemID)
				}
				// Quantity already returned for this line across prior returns.
				var alreadyReturned float64
				if err := txApp.DB().NewQuery(`
					SELECT COALESCE(SUM(quantity), 0)
					FROM bill_return_items
					WHERE bill_item = {:id}
				`).Bind(dbx.Params{"id": ri.BillItemID}).Row(&alreadyReturned); err != nil {
					return err
				}
				originalQty := it.GetFloat("quantity")
				remaining := originalQty - alreadyReturned
				if ri.Quantity > remaining+0.000001 {
					return fmt.Errorf("only %g unit(s) left to return for %s", remaining, it.GetString("product_name"))
				}

				lineTotal := it.GetFloat("line_total")
				taxAmount := lineTotal * it.GetFloat("tax_rate") / 100
				fraction := ri.Quantity / originalQty
				lines = append(lines, returnLine{item: it, quantity: ri.Quantity, lineTotal: lineTotal, taxAmount: taxAmount})
				returnedGross += (lineTotal + taxAmount) * fraction
			}

			// Refund = the returned lines' gross share of the bill, scaled by
			// grand_total/grossOfBill so a whole-bill discount is allocated
			// proportionally and the remaining bill value stays consistent.
			grossOfBill := bill.GetFloat("subtotal") + bill.GetFloat("tax_total") - lineDiscountTotal
			ratio := 1.0
			if grossOfBill > 0 {
				ratio = bill.GetFloat("grand_total") / grossOfBill
				if ratio < 0 {
					ratio = 0
				}
				if ratio > 1 {
					ratio = 1
				}
			}

			// Restore stock per product (one UPDATE each, re-insert if the
			// stock row was deleted since the sale).
			stockCol, err := txApp.FindCollectionByNameOrId("stock")
			if err != nil {
				return err
			}
			movementsCol, err := txApp.FindCollectionByNameOrId("stock_movements")
			if err != nil {
				return err
			}
			productQty := make(map[string]float64, len(lines))
			var productOrder []string
			for _, ln := range lines {
				pid := ln.item.GetString("product")
				if _, ok := productQty[pid]; !ok {
					productOrder = append(productOrder, pid)
				}
				productQty[pid] += ln.quantity
			}
			for _, pid := range productOrder {
				qty := productQty[pid]
				result, err := txApp.DB().NewQuery(`
					UPDATE stock
					SET quantity = quantity + {:qty}
					WHERE product = {:product} AND location = {:location}
				`).Bind(dbx.Params{
					"qty":      qty,
					"product":  pid,
					"location": shopId,
				}).Execute()
				if err != nil {
					return err
				}
				rowsAffected, _ := result.RowsAffected()
				if rowsAffected == 0 {
					sr := core.NewRecord(stockCol)
					sr.Set("product", pid)
					sr.Set("location", shopId)
					sr.Set("quantity", qty)
					if err := txApp.Save(sr); err != nil {
						return err
					}
				}

				mv := core.NewRecord(movementsCol)
				mv.Set("product", pid)
				mv.Set("location", shopId)
				mv.Set("type", "return")
				mv.Set("quantity", qty)
				mv.Set("reference", billNumber)
				mv.Set("note", fmt.Sprintf("Return — %s", billNumber))
				if err := txApp.Save(mv); err != nil {
					return err
				}
			}

			// Per-line refund breakdown (mirror of the sale line, scaled to the
			// returned quantity) and the header total.
			type returnLineRefund struct {
				line      returnLine
				discount  float64
				lineTotal float64
				taxAmount float64
				refund    float64
			}
			var refunds []returnLineRefund
			for _, ln := range lines {
				fraction := ln.quantity / ln.item.GetFloat("quantity")
				lineGross := (ln.lineTotal + ln.taxAmount) * fraction
				refund := math.Round(lineGross*ratio*100) / 100
				refundTotal += refund
				refunds = append(refunds, returnLineRefund{
					line:      ln,
					discount:  math.Round(ln.item.GetFloat("discount_amount")*fraction*100) / 100,
					lineTotal: math.Round(ln.lineTotal*fraction*100) / 100,
					taxAmount: math.Round(ln.taxAmount*fraction*100) / 100,
					refund:    refund,
				})
			}
			refundTotal = math.Round(refundTotal*100) / 100

			// Return header.
			retCol, err := txApp.FindCollectionByNameOrId("bill_returns")
			if err != nil {
				return err
			}
			ret := core.NewRecord(retCol)
			ret.Set("bill", req.BillID)
			ret.Set("shop", shopId)
			ret.Set("payment_method", bill.GetString("payment_method"))
			ret.Set("refund_total", refundTotal)
			ret.Set("created_by", e.Auth.Id)
			ret.Set("note", req.Note)
			if err := txApp.Save(ret); err != nil {
				return err
			}
			returnId = ret.Id

			// Return line items.
			riCol, err := txApp.FindCollectionByNameOrId("bill_return_items")
			if err != nil {
				return err
			}
			for _, rf := range refunds {
				ln := rf.line
				rec := core.NewRecord(riCol)
				rec.Set("bill_return", returnId)
				rec.Set("bill", req.BillID)
				rec.Set("bill_item", ln.item.Id)
				rec.Set("product", ln.item.GetString("product"))
				rec.Set("product_name", ln.item.GetString("product_name"))
				rec.Set("quantity", ln.quantity)
				rec.Set("unit_price", ln.item.GetFloat("unit_price"))
				rec.Set("tax_rate", ln.item.GetFloat("tax_rate"))
				rec.Set("discount_percent", ln.item.GetFloat("discount_percent"))
				rec.Set("discount_amount", rf.discount)
				rec.Set("line_total", rf.lineTotal)
				rec.Set("tax_amount", rf.taxAmount)
				rec.Set("refund_amount", rf.refund)
				if err := txApp.Save(rec); err != nil {
					return err
				}
			}

			// Log the operation.
			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/bills/return — %s refund %.2f by %s", billNumber, refundTotal, e.Auth.Id))
				logRec.Set("status_code", 201)
				logRec.Set("details", fmt.Sprintf("Shop: %s | Items: %d | Note: %s", shopId, len(lines), req.Note))
				logRec.Set("source", "billing")
				logRec.Set("user_id", e.Auth.Id)
				_ = txApp.Save(logRec)
			}

			return nil
		})

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusCreated, map[string]any{
			"return_id":    returnId,
			"bill_number":  billNumber,
			"refund_total": refundTotal,
		})
	}
}
