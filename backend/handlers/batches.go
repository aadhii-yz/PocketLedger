package handlers

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/aadhii-yz/PocketLedger/backend/services"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

type BatchItemRequest struct {
	ProductID string  `json:"product_id"`
	Quantity  float64 `json:"quantity"`
}

type CreateBatchRequest struct {
	LocationID  string             `json:"location_id"`
	VendorID    string             `json:"vendor_id"`
	BatchNumber string             `json:"batch_number"` // optional; auto-generated when empty
	Note        string             `json:"note"`
	Items       []BatchItemRequest `json:"items"`
}

// CreateBatch creates a purchase batch: one stock_batches header plus one
// purchase movement per line item, all stock deltas applied in a single
// transaction. The batch label is resolved server-side: an explicit
// batch_number wins, otherwise "{Vendor} - {date}" when a vendor is given,
// otherwise an auto PUR-{YYYY-MM-DD}-{NNN} number.
func CreateBatch(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req CreateBatchRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if req.LocationID == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "location_id is required"})
		}
		if len(req.Items) == 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "items cannot be empty"})
		}
		seen := make(map[string]bool, len(req.Items))
		for _, item := range req.Items {
			if item.ProductID == "" {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "each item must have a product_id"})
			}
			if item.Quantity <= 0 {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "all item quantities must be positive"})
			}
			if seen[item.ProductID] {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "duplicate product in items"})
			}
			seen[item.ProductID] = true
		}

		var vendorName string
		if req.VendorID != "" {
			vendor, err := app.FindRecordById("vendors", req.VendorID)
			if err != nil {
				return e.JSON(http.StatusBadRequest, map[string]string{"message": "vendor not found"})
			}
			vendorName = vendor.GetString("name")
		}

		var batchID, batchNumber string

		// Retry loop: handles batch_number unique-constraint collisions under concurrency.
		var err error
		maxRetries := 5
		for range maxRetries {
			err = app.RunInTransaction(func(txApp core.App) error {
				// Resolve the batch label (server-side is authoritative).
				label, err := resolveBatchNumber(txApp, req.BatchNumber, vendorName)
				if err != nil {
					return err
				}
				batchNumber = label

				// Validate every product exists up front.
				for _, item := range req.Items {
					if _, err := txApp.FindRecordById("products", item.ProductID); err != nil {
						return fmt.Errorf("product %s not found", item.ProductID)
					}
				}

				batchCol, err := txApp.FindCollectionByNameOrId("stock_batches")
				if err != nil {
					return err
				}
				br := core.NewRecord(batchCol)
				br.Set("batch_number", batchNumber)
				if req.VendorID != "" {
					br.Set("vendor", req.VendorID)
				}
				br.Set("location", req.LocationID)
				br.Set("note", req.Note)
				br.Set("item_count", len(req.Items))
				var total float64
				for _, item := range req.Items {
					total += item.Quantity
				}
				br.Set("total_quantity", total)
				if err := txApp.Save(br); err != nil {
					return err
				}
				batchID = br.Id

				movCol, err := txApp.FindCollectionByNameOrId("stock_movements")
				if err != nil {
					return err
				}
				for _, item := range req.Items {
					if err := applyStockDelta(txApp, item.ProductID, req.LocationID, item.Quantity); err != nil {
						return err
					}
					mv := core.NewRecord(movCol)
					mv.Set("product", item.ProductID)
					mv.Set("location", req.LocationID)
					mv.Set("type", "purchase")
					mv.Set("quantity", item.Quantity)
					mv.Set("batch", batchID)
					mv.Set("reference", batchNumber)
					mv.Set("note", req.Note)
					if err := txApp.Save(mv); err != nil {
						return err
					}
				}

				if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
					logRec := core.NewRecord(logsCol)
					logRec.Set("level", "INFO")
					logRec.Set("message", fmt.Sprintf("POST /api/custom/stock/batches/create — %s", batchNumber))
					logRec.Set("status_code", 201)
					logRec.Set("details", fmt.Sprintf("Location: %s | Vendor: %s | Items: %d | Qty: %.2f", req.LocationID, vendorName, len(req.Items), total))
					logRec.Set("source", "stock")
					logRec.Set("user_id", e.Auth.Id)
					_ = txApp.Save(logRec)
				}
				return nil
			})

			if err == nil {
				break // success
			}
			// Retry on batch_number unique constraint collision.
			if strings.Contains(err.Error(), "idx_batches_number") || strings.Contains(err.Error(), "UNIQUE constraint") {
				continue
			}
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": "failed to generate unique batch number, please retry"})
		}
		return e.JSON(http.StatusCreated, map[string]any{
			"batch_id":     batchID,
			"batch_number": batchNumber,
		})
	}
}

// resolveBatchNumber picks the batch label: explicit input wins, then
// vendor-date, then auto. Runs inside the transaction so the collision checks
// see the committed state.
func resolveBatchNumber(txApp core.App, explicit, vendorName string) (string, error) {
	if explicit != "" {
		return explicit, nil
	}
	if vendorName != "" {
		return services.VendorBatchLabel(txApp, vendorName, time.Now())
	}
	return services.NextBatchNumber(txApp)
}

// NextBatchNumberPreview returns the next auto batch number so the client can
// preview the label in the input modal. The authoritative label is resolved
// server-side inside the create transaction.
func NextBatchNumberPreview(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		num, err := services.NextBatchNumber(app)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"batch_number": num})
	}
}

// ListBatches returns purchase batches newest-first with vendor/location names.
// Query params: vendor_id, location_id (optional filters).
func ListBatches(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		filter := "id != ''"
		params := dbx.Params{}
		if v := e.Request.URL.Query().Get("vendor_id"); v != "" {
			filter += " && vendor = {:vendor}"
			params["vendor"] = v
		}
		if l := e.Request.URL.Query().Get("location_id"); l != "" {
			filter += " && location = {:location}"
			params["location"] = l
		}

		records, err := app.FindRecordsByFilter("stock_batches", filter, "", 0, 0, params)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}

		// Newest-first (created is registered as a field, but keep the Go-side
		// sort for consistency with StockMovements).
		sort.Slice(records, func(i, j int) bool {
			return records[i].GetDateTime("created").After(records[j].GetDateTime("created"))
		})

		vendorMap, locMap := batchNameMaps(app)
		result := make([]map[string]any, 0, len(records))
		for _, r := range records {
			vendorID := r.GetString("vendor")
			locID := r.GetString("location")
			result = append(result, map[string]any{
				"id":             r.Id,
				"batch_number":   r.GetString("batch_number"),
				"vendor":         vendorID,
				"vendor_name":    vendorMap[vendorID],
				"location":       locID,
				"location_name":  locMap[locID],
				"note":           r.GetString("note"),
				"item_count":     r.GetFloat("item_count"),
				"total_quantity": r.GetFloat("total_quantity"),
				"created":        r.GetString("created"),
			})
		}
		return e.JSON(http.StatusOK, result)
	}
}

// BatchDetail returns a batch header plus its line items (product name, sku,
// quantity, created time), newest line first.
func BatchDetail(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")
		batch, err := app.FindRecordById("stock_batches", id)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "batch not found"})
		}

		movements, err := app.FindRecordsByFilter("stock_movements", "batch = {:b}", "", 0, 0, dbx.Params{"b": id})
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		sort.Slice(movements, func(i, j int) bool {
			return movements[i].GetDateTime("created").After(movements[j].GetDateTime("created"))
		})

		productMap := make(map[string]map[string]string)
		productIDs := make([]string, 0, len(movements))
		for _, m := range movements {
			pid := m.GetString("product")
			if _, ok := productMap[pid]; !ok {
				productIDs = append(productIDs, pid)
			}
		}
		if len(productIDs) > 0 {
			if prods, err := app.FindRecordsByFilter("products", "id != ''", "", 0, 0); err == nil {
				for _, p := range prods {
					productMap[p.Id] = map[string]string{
						"name": p.GetString("name"),
						"sku":  p.GetString("sku"),
					}
				}
			}
		}

		vendorMap, locMap := batchNameMaps(app)
		items := make([]map[string]any, 0, len(movements))
		for _, m := range movements {
			pid := m.GetString("product")
			info := productMap[pid]
			items = append(items, map[string]any{
				"product_id": pid,
				"product_name": info["name"],
				"sku":          info["sku"],
				"quantity":     m.GetFloat("quantity"),
				"created":      m.GetString("created"),
			})
		}

		return e.JSON(http.StatusOK, map[string]any{
			"id":             batch.Id,
			"batch_number":   batch.GetString("batch_number"),
			"vendor":         batch.GetString("vendor"),
			"vendor_name":    vendorMap[batch.GetString("vendor")],
			"location":       batch.GetString("location"),
			"location_name":  locMap[batch.GetString("location")],
			"note":           batch.GetString("note"),
			"item_count":     batch.GetFloat("item_count"),
			"total_quantity": batch.GetFloat("total_quantity"),
			"created":        batch.GetString("created"),
			"items":          items,
		})
	}
}

// batchNameMaps builds vendor-id → name and location-id → name lookup maps.
func batchNameMaps(app core.App) (map[string]string, map[string]string) {
	vendorMap := make(map[string]string)
	if vendors, err := app.FindRecordsByFilter("vendors", "id != ''", "", 0, 0); err == nil {
		for _, v := range vendors {
			vendorMap[v.Id] = v.GetString("name")
		}
	}
	locMap := make(map[string]string)
	if locs, err := app.FindRecordsByFilter("locations", "id != ''", "", 0, 0); err == nil {
		for _, l := range locs {
			locMap[l.Id] = l.GetString("name")
		}
	}
	return vendorMap, locMap
}
