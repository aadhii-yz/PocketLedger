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
