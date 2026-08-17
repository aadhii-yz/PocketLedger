package handlers

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/aadhii-yz/PocketLedger/backend/services"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

const errUnique = "UNIQUE constraint"

type transferItemInput struct {
	ProductID string  `json:"product_id"`
	Quantity  float64 `json:"quantity"`
	Note      string  `json:"note"`
}

type createTransferRequest struct {
	FromLocation string              `json:"from_location"`
	ToLocation   string              `json:"to_location"`
	Notes        string              `json:"notes"`
	BatchIDs     []string            `json:"batch_ids"`
	Items        []transferItemInput `json:"items"`
}

// ListTransfers returns transfers with optional ?status=, ?from_location=, ?to_location= filters.
func ListTransfers(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		q := e.Request.URL.Query()
		var parts []string
		params := dbx.Params{}

		if s := q.Get("status"); s != "" {
			parts = append(parts, "status = {:status}")
			params["status"] = s
		}
		if f := q.Get("from_location"); f != "" {
			parts = append(parts, "from_location = {:from}")
			params["from"] = f
		}
		if t := q.Get("to_location"); t != "" {
			parts = append(parts, "to_location = {:to}")
			params["to"] = t
		}

		filter := "id != ''"
		if len(parts) > 0 {
			filter = strings.Join(parts, " && ")
		}

		records, err := app.FindRecordsByFilter(
			"stock_transfers", filter, "-created", 0, 0, params,
		)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}

		// Pre-fetch all locations and batches once to avoid N+1 queries.
		allLocations, _ := app.FindRecordsByFilter("locations", "id != ''", "name", 0, 0)
		locMap := make(map[string]string, len(allLocations))
		for _, loc := range allLocations {
			locMap[loc.Id] = loc.GetString("name")
		}
		allBatches, _ := app.FindRecordsByFilter("stock_batches", "id != ''", "", 0, 0)
		batchMap := make(map[string]string, len(allBatches))
		for _, b := range allBatches {
			batchMap[b.Id] = b.GetString("batch_number")
		}

		// Line-item counts per transfer. A transfer missing from this map has
		// zero items — its products were deleted and the cascade wiped the
		// items, leaving an empty (orphaned) transfer.
		type itemCountRow struct {
			Transfer string `db:"transfer"`
			Count    int    `db:"count"`
		}
		var itemCountRows []itemCountRow
		itemCounts := make(map[string]int, len(records))
		if err := app.DB().NewQuery(
			"SELECT transfer, COUNT(*) AS count FROM stock_transfer_items GROUP BY transfer",
		).All(&itemCountRows); err == nil {
			for _, row := range itemCountRows {
				itemCounts[row.Transfer] = row.Count
			}
		}

		result := make([]map[string]any, 0, len(records))
		for _, r := range records {
			batchIDs := r.GetStringSlice("batch_ids")
			batchNumbers := make([]string, 0, len(batchIDs))
			for _, bid := range batchIDs {
				if num, ok := batchMap[bid]; ok {
					batchNumbers = append(batchNumbers, num)
				}
			}
			result = append(result, map[string]any{
				"id":                 r.Id,
				"transfer_number":    r.GetString("transfer_number"),
				"from_location":      r.GetString("from_location"),
				"from_location_name": locMap[r.GetString("from_location")],
				"to_location":        r.GetString("to_location"),
				"to_location_name":   locMap[r.GetString("to_location")],
				"status":             r.GetString("status"),
				"notes":              r.GetString("notes"),
				"batch_ids":          batchIDs,
				"batch_numbers":      batchNumbers,
				"item_count":         itemCounts[r.Id],
				"created_by":         r.GetString("created_by"),
				"created":            r.GetString("created"),
			})
		}
		return e.JSON(http.StatusOK, result)
	}
}

// GetTransfer returns a single transfer header plus its line items.
func GetTransfer(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")
		transfer, err := app.FindRecordById("stock_transfers", id)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "transfer not found"})
		}

		allLocations, _ := app.FindRecordsByFilter("locations", "id != ''", "name", 0, 0)
		locMap := make(map[string]string, len(allLocations))
		for _, loc := range allLocations {
			locMap[loc.Id] = loc.GetString("name")
		}
		allBatches, _ := app.FindRecordsByFilter("stock_batches", "id != ''", "", 0, 0)
		batchMap := make(map[string]string, len(allBatches))
		for _, b := range allBatches {
			batchMap[b.Id] = b.GetString("batch_number")
		}
		batchIDs := transfer.GetStringSlice("batch_ids")
		batchNumbers := make([]string, 0, len(batchIDs))
		for _, bid := range batchIDs {
			if num, ok := batchMap[bid]; ok {
				batchNumbers = append(batchNumbers, num)
			}
		}

		items, err := app.FindRecordsByFilter(
			"stock_transfer_items", "transfer = {:t}", "", 0, 0,
			dbx.Params{"t": id},
		)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}

		type productInfo struct {
			sku   string
			price float64
		}
		productMap := make(map[string]productInfo)
		if prods, err := app.FindRecordsByFilter("products", "id != ''", "", 0, 0); err == nil {
			for _, p := range prods {
				productMap[p.Id] = productInfo{
					sku:   p.GetString("sku"),
					price: p.GetFloat("selling_price"),
				}
			}
		}

		itemResult := make([]map[string]any, 0, len(items))
		for _, it := range items {
			pid := it.GetString("product")
			info := productMap[pid]
			itemResult = append(itemResult, map[string]any{
				"product_id":    pid,
				"product_name":  it.GetString("product_name"),
				"sku":           info.sku,
				"selling_price": info.price,
				"quantity":      it.GetFloat("quantity"),
				"note":          it.GetString("note"),
			})
		}

		return e.JSON(http.StatusOK, map[string]any{
			"id":                 transfer.Id,
			"transfer_number":    transfer.GetString("transfer_number"),
			"from_location":      transfer.GetString("from_location"),
			"from_location_name": locMap[transfer.GetString("from_location")],
			"to_location":        transfer.GetString("to_location"),
			"to_location_name":   locMap[transfer.GetString("to_location")],
			"status":             transfer.GetString("status"),
			"notes":              transfer.GetString("notes"),
			"batch_ids":          batchIDs,
			"batch_numbers":      batchNumbers,
			"created_by":         transfer.GetString("created_by"),
			"created":            transfer.GetString("created"),
			"items":              itemResult,
		})
	}
}

// CreateTransfer creates a pending stock transfer with its line items.
func CreateTransfer(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req createTransferRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if req.FromLocation == "" || req.ToLocation == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "from_location and to_location are required"})
		}
		if req.FromLocation == req.ToLocation {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "from_location and to_location must be different"})
		}
		if len(req.Items) == 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "items cannot be empty"})
		}
		for _, item := range req.Items {
			if item.Quantity <= 0 {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "all item quantities must be positive"})
			}
		}

		var transferId, transferNumber string

		// Retry loop: handles transfer_number unique-constraint collisions under concurrency.
		var err error
		maxRetries := 5
		for retry := 0; retry < maxRetries; retry++ {
			err = app.RunInTransaction(func(txApp core.App) error {
				// Validate referenced stock bills exist.
				for _, bid := range req.BatchIDs {
					if _, err := txApp.FindRecordById("stock_batches", bid); err != nil {
						return fmt.Errorf("stock bill %s not found", bid)
					}
				}
				// Validate stock availability before creating any records.
				for _, item := range req.Items {
					product, err := txApp.FindRecordById("products", item.ProductID)
					if err != nil {
						return fmt.Errorf("product %s not found", item.ProductID)
					}
					// Validate stock availability using atomic check.
					var curQty float64
					err = txApp.DB().NewQuery("SELECT quantity FROM stock WHERE product = {:p} AND location = {:l}").
						Bind(dbx.Params{"p": item.ProductID, "l": req.FromLocation}).Row(&curQty)
					if err != nil {
						return fmt.Errorf("no stock record for %q at source location — add stock first", product.GetString("name"))
					}
					if curQty < item.Quantity {
						return fmt.Errorf("insufficient stock for %q at source (available: %.2f, requested: %.2f)",
							product.GetString("name"), curQty, item.Quantity)
					}
				}

				num, err := services.NextTransferNumber(txApp)
				if err != nil {
					return err
				}
				transferNumber = num

				trCol, err := txApp.FindCollectionByNameOrId("stock_transfers")
				if err != nil {
					return err
				}
				tr := core.NewRecord(trCol)
				tr.Set("transfer_number", transferNumber)
				tr.Set("from_location", req.FromLocation)
				tr.Set("to_location", req.ToLocation)
				tr.Set("status", "pending")
				tr.Set("notes", req.Notes)
				tr.Set("batch_ids", req.BatchIDs)
				tr.Set("created_by", e.Auth.Id)
				if err := txApp.Save(tr); err != nil {
					return err
				}
				transferId = tr.Id

				tiCol, err := txApp.FindCollectionByNameOrId("stock_transfer_items")
				if err != nil {
					return err
				}
				for _, item := range req.Items {
					product, err := txApp.FindRecordById("products", item.ProductID)
					if err != nil {
						return fmt.Errorf("product %s not found: %w", item.ProductID, err)
					}
					ti := core.NewRecord(tiCol)
					ti.Set("transfer", transferId)
					ti.Set("product", product.Id)
					ti.Set("product_name", product.GetString("name"))
					ti.Set("quantity", item.Quantity)
					ti.Set("note", item.Note)
					if err := txApp.Save(ti); err != nil {
						return err
					}
				}

				if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
					logRec := core.NewRecord(logsCol)
					logRec.Set("level", "INFO")
					logRec.Set("message", fmt.Sprintf("POST /api/custom/transfers/create — %s created", transferNumber))
					logRec.Set("status_code", 201)
					logRec.Set("details", fmt.Sprintf("From: %s → To: %s | Items: %d", req.FromLocation, req.ToLocation, len(req.Items)))
					logRec.Set("source", "stock")
					logRec.Set("user_id", e.Auth.Id)
					_ = txApp.Save(logRec)
				}
				return nil
			})

			if err == nil {
				break // success
			}
			// Retry on transfer_number unique constraint collision.
			if strings.Contains(err.Error(), "idx_transfers_number") || strings.Contains(err.Error(), "UNIQUE constraint") {
				continue
			}
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": "failed to generate unique transfer number, please retry"})
		}
		return e.JSON(http.StatusCreated, map[string]any{
			"transfer_id":     transferId,
			"transfer_number": transferNumber,
		})
	}
}

// CompleteTransfer atomically deducts source stock, credits destination stock,
// logs movements, and sets status to completed.
func CompleteTransfer(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")

		err := app.RunInTransaction(func(txApp core.App) error {
			transfer, err := txApp.FindRecordById("stock_transfers", id)
			if err != nil {
				return fmt.Errorf("transfer not found: %w", err)
			}
			if transfer.GetString("status") != "pending" {
				return fmt.Errorf("only pending transfers can be completed (current status: %s)", transfer.GetString("status"))
			}

			fromLoc := transfer.GetString("from_location")
			toLoc := transfer.GetString("to_location")
			transferNumber := transfer.GetString("transfer_number")

			items, err := txApp.FindRecordsByFilter(
				"stock_transfer_items",
				"transfer = {:transfer}",
				"", 0, 0,
				dbx.Params{"transfer": id},
			)
			if err != nil {
				return fmt.Errorf("failed to load transfer items: %w", err)
			}
			if len(items) == 0 {
				return fmt.Errorf("transfer has no items")
			}

			stockCol, err := txApp.FindCollectionByNameOrId("stock")
			if err != nil {
				return err
			}
			movCol, err := txApp.FindCollectionByNameOrId("stock_movements")
			if err != nil {
				return err
			}

			for _, item := range items {
				productId := item.GetString("product")
				productName := item.GetString("product_name")
				qty := item.GetFloat("quantity")

				// Atomic deduction from source location.
				result, err := txApp.DB().NewQuery(`
					UPDATE stock
					SET quantity = quantity - {:qty}
					WHERE product = {:product} AND location = {:location}
					  AND quantity - {:qty} >= 0
				`).Bind(dbx.Params{
					"qty":      qty,
					"product":  productId,
					"location": fromLoc,
				}).Execute()
				if err != nil {
					return err
				}
				rowsAffected, _ := result.RowsAffected()
				if rowsAffected == 0 {
					var count int
					txApp.DB().NewQuery("SELECT COUNT(*) FROM stock WHERE product = {:p} AND location = {:l}").
						Bind(dbx.Params{"p": productId, "l": fromLoc}).Row(&count)
					if count == 0 {
						return fmt.Errorf("no stock record for %q at source location — add stock first", productName)
					}
					return fmt.Errorf("insufficient stock for %q at source (available: %.2f, requested: %.2f)",
						productName, 0.0, qty)
				}

				// Atomic credit to destination location — update first, insert if missing.
				result2, err := txApp.DB().NewQuery(`
					UPDATE stock
					SET quantity = quantity + {:qty}
					WHERE product = {:product} AND location = {:location}
				`).Bind(dbx.Params{
					"qty":      qty,
					"product":  productId,
					"location": toLoc,
				}).Execute()
				if err != nil {
					return err
				}
				rowsAffected2, _ := result2.RowsAffected()
				if rowsAffected2 == 0 {
					toSR := core.NewRecord(stockCol)
					toSR.Set("product", productId)
					toSR.Set("location", toLoc)
					toSR.Set("quantity", qty)
					if err := txApp.Save(toSR); err != nil {
						// Unique constraint: another txn created a row for this (product,location).
						// Update with delta instead. Only mask unique-constraint errors.
						if strings.Contains(err.Error(), errUnique) {
							txApp.DB().NewQuery(`
								UPDATE stock
								SET quantity = quantity + {:qty}
								WHERE product = {:product} AND location = {:location}
							`).Bind(dbx.Params{
								"qty":      qty,
								"product":  productId,
								"location": toLoc,
							}).Execute()
						} else {
							return err
						}
					}
				}

				// Movement: transfer_out from source.
				mvOut := core.NewRecord(movCol)
				mvOut.Set("product", productId)
				mvOut.Set("location", fromLoc)
				mvOut.Set("type", "transfer_out")
				mvOut.Set("quantity", -qty)
				mvOut.Set("reference", transferNumber)
				mvOut.Set("note", fmt.Sprintf("Transfer out — %s", transferNumber))
				if err := txApp.Save(mvOut); err != nil {
					return err
				}

				// Movement: transfer_in to destination.
				mvIn := core.NewRecord(movCol)
				mvIn.Set("product", productId)
				mvIn.Set("location", toLoc)
				mvIn.Set("type", "transfer_in")
				mvIn.Set("quantity", qty)
				mvIn.Set("reference", transferNumber)
				mvIn.Set("note", fmt.Sprintf("Transfer in — %s", transferNumber))
				if err := txApp.Save(mvIn); err != nil {
					return err
				}
			}

			// Mark transfer as completed.
			transfer.Set("status", "completed")
			if err := txApp.Save(transfer); err != nil {
				return err
			}

			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/transfers/%s/complete — %s completed", id, transferNumber))
				logRec.Set("status_code", 200)
				logRec.Set("details", fmt.Sprintf("From: %s → To: %s | Items: %d", fromLoc, toLoc, len(items)))
				logRec.Set("source", "stock")
				logRec.Set("user_id", e.Auth.Id)
				_ = txApp.Save(logRec)
			}
			return nil
		})

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"status": "completed"})
	}
}

// CancelTransfer sets a pending transfer to cancelled. No stock changes.
func CancelTransfer(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")

		err := app.RunInTransaction(func(txApp core.App) error {
			transfer, err := txApp.FindRecordById("stock_transfers", id)
			if err != nil {
				return fmt.Errorf("transfer not found: %w", err)
			}
			if transfer.GetString("status") != "pending" {
				return fmt.Errorf("only pending transfers can be cancelled (current status: %s)", transfer.GetString("status"))
			}

			transfer.Set("status", "cancelled")
			if err := txApp.Save(transfer); err != nil {
				return err
			}

			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/transfers/%s/cancel — %s cancelled", id, transfer.GetString("transfer_number")))
				logRec.Set("status_code", 200)
				logRec.Set("source", "stock")
				logRec.Set("user_id", e.Auth.Id)
				_ = txApp.Save(logRec)
			}
			return nil
		})

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"status": "cancelled"})
	}
}

// DeleteTransfer removes an orphaned transfer header — one whose line items
// were all cascade-deleted when their products were deleted (leaving an empty
// transfer that can never be completed). Guarded: only transfers with zero
// items can be deleted, so an intact transfer that still documents a stock
// movement can never be removed.
func DeleteTransfer(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")

		err := app.RunInTransaction(func(txApp core.App) error {
			transfer, err := txApp.FindRecordById("stock_transfers", id)
			if err != nil {
				return fmt.Errorf("transfer not found: %w", err)
			}

			var itemCount int
			if err := txApp.DB().NewQuery(
				"SELECT COUNT(*) FROM stock_transfer_items WHERE transfer = {:t}",
			).Bind(dbx.Params{"t": id}).Row(&itemCount); err != nil {
				return err
			}
			if itemCount > 0 {
				return fmt.Errorf("transfer %s still has %d item(s) — cannot delete an intact transfer",
					transfer.GetString("transfer_number"), itemCount)
			}

			number := transfer.GetString("transfer_number")
			if err := txApp.Delete(transfer); err != nil {
				return err
			}

			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/transfers/%s/delete — %s deleted (empty)", id, number))
				logRec.Set("status_code", 200)
				logRec.Set("details", "Transfer had no line items — products were deleted")
				logRec.Set("source", "stock")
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
