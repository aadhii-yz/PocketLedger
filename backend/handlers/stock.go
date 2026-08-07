package handlers

import (
	"fmt"
	"math"
	"net/http"
	"sort"

	"github.com/aadhii-yz/PocketLedger/backend/services"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

type StockAdjustRequest struct {
	ProductID  string  `json:"product_id"`
	LocationID string  `json:"location_id"`
	Quantity   float64 `json:"quantity"` // positive = add, negative = remove
	Type       string  `json:"type"`     // purchase | adjustment | return
	Note       string  `json:"note"`
}

// AdjustStock manually adjusts a product's stock at a specific location and logs the movement.
func AdjustStock(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req StockAdjustRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if req.ProductID == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "product_id is required"})
		}
		if req.LocationID == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "location_id is required"})
		}
		validTypes := map[string]bool{"purchase": true, "adjustment": true}
		if !validTypes[req.Type] {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "type must be one of: purchase, adjustment"})
		}
		if math.IsNaN(req.Quantity) || math.IsInf(req.Quantity, 0) || req.Quantity == 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "quantity must be a non-zero number"})
		}
		if req.Type == "purchase" && req.Quantity < 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "purchase quantity must be positive"})
		}

		err := app.RunInTransaction(func(txApp core.App) error {
			// Atomic stock update — no race condition.
			if err := applyStockDelta(txApp, req.ProductID, req.LocationID, req.Quantity); err != nil {
				return err
			}

			movCol, err := txApp.FindCollectionByNameOrId("stock_movements")
			if err != nil {
				return err
			}
			mv := core.NewRecord(movCol)
			mv.Set("product", req.ProductID)
			mv.Set("location", req.LocationID)
			mv.Set("type", req.Type)
			mv.Set("quantity", req.Quantity)
			mv.Set("note", req.Note)
			if err := txApp.Save(mv); err != nil {
				return err
			}

			if logsCol, lerr := txApp.FindCollectionByNameOrId("system_logs"); lerr == nil {
				logRec := core.NewRecord(logsCol)
				logRec.Set("level", "INFO")
				logRec.Set("message", fmt.Sprintf("POST /api/custom/stock/adjust — %s | product: %s", req.Type, req.ProductID))
				logRec.Set("status_code", 200)
				logRec.Set("details", fmt.Sprintf("Location: %s | Quantity: %.2f | Note: %s", req.LocationID, req.Quantity, req.Note))
				logRec.Set("source", "stock")
				logRec.Set("user_id", e.Auth.Id)
				_ = txApp.Save(logRec)
			}

			return nil
		})

		if err != nil {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"status": "ok"})
	}
}

// applyStockDelta atomically applies a signed quantity delta to a product's
// stock at a location, creating the stock row if it doesn't exist. Negative
// deltas are only allowed against an existing row with sufficient quantity.
// Must be called inside a transaction.
func applyStockDelta(txApp core.App, productID, locationID string, delta float64) error {
	result, err := txApp.DB().NewQuery(`
		UPDATE stock
		SET quantity = quantity + {:delta}
		WHERE product = {:product} AND location = {:location}
		  AND quantity + {:delta} >= 0
	`).Bind(dbx.Params{
		"delta":    delta,
		"product":  productID,
		"location": locationID,
	}).Execute()
	if err != nil {
		return err
	}

	rowsAffected, _ := result.RowsAffected()
	if rowsAffected == 0 {
		// Either the row doesn't exist, or the negative guard blocked it.
		var count int
		if err := txApp.DB().NewQuery("SELECT COUNT(*) FROM stock WHERE product = {:p} AND location = {:l}").
			Bind(dbx.Params{"p": productID, "l": locationID}).Row(&count); err != nil {
			return err
		}
		if count > 0 {
			return fmt.Errorf("adjustment would result in negative stock")
		}
		if delta < 0 {
			return fmt.Errorf("cannot set negative stock for a new product")
		}
		// Insert new stock record.
		stockCol, err := txApp.FindCollectionByNameOrId("stock")
		if err != nil {
			return err
		}
		sr := core.NewRecord(stockCol)
		sr.Set("product", productID)
		sr.Set("location", locationID)
		sr.Set("quantity", delta)
		return txApp.Save(sr)
	}
	return nil
}

type UpdateThresholdRequest struct {
	StockID   string  `json:"stock_id"`
	Threshold float64 `json:"low_stock_threshold"`
}

// UpdateStockThreshold updates the low_stock_threshold for a stock record.
// This is a narrow endpoint that only changes the threshold field, so stock_entry
// can set reorder levels without having full PATCH access to the stock collection.
func UpdateStockThreshold(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req UpdateThresholdRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if req.StockID == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "stock_id is required"})
		}
		if req.Threshold < 0 {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "threshold must be non-negative"})
		}

		stock, err := app.FindRecordById("stock", req.StockID)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "stock record not found"})
		}

		// Update via raw SQL instead of app.Save: quantity is Required (non-zero)
		// in the schema, so a stock record sitting at 0 (out of stock) would fail
		// record-level validation even though this endpoint only touches the
		// threshold.
		if _, err := app.DB().NewQuery(`
			UPDATE stock
			SET low_stock_threshold = {:threshold}
			WHERE id = {:id}
		`).Bind(dbx.Params{
			"threshold": req.Threshold,
			"id":        stock.Id,
		}).Execute(); err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}

		return e.JSON(http.StatusOK, map[string]string{"status": "ok"})
	}
}

// StockAlerts returns products at or below their low_stock_threshold.
func StockAlerts(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		locationId := e.Request.URL.Query().Get("location_id")
		items, err := services.GetLowStock(app, locationId)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, items)
	}
}

// StockMovements returns stock movement history for a product, sorted newest-first.
// Query param: product_id (required)
func StockMovements(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		productId := e.Request.URL.Query().Get("product_id")
		if productId == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "product_id is required"})
		}

		records, err := app.FindRecordsByFilter(
			"stock_movements",
			"product = {:product}",
			"", 0, 0,
			dbx.Params{"product": productId},
		)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}

		// Sort newest-first in Go code (the "created" field is stored internally
		// by PocketBase but isn't registered in the collection's Fields list, so
		// FindRecordsByFilter cannot sort by it).
		sort.Slice(records, func(i, j int) bool {
			return records[i].GetDateTime("created").After(records[j].GetDateTime("created"))
		})

		// Fetch location names for any referenced locations.
		allLocations, _ := app.FindRecordsByFilter("locations", "id != ''", "name", 0, 0)
		locMap := make(map[string]string, len(allLocations))
		for _, loc := range allLocations {
			locMap[loc.Id] = loc.GetString("name")
		}

		result := make([]map[string]any, 0, len(records))
		for _, r := range records {
			locId := r.GetString("location")
			result = append(result, map[string]any{
				"id":             r.Id,
				"type":           r.GetString("type"),
				"quantity":       r.GetFloat("quantity"),
				"location":       locId,
				"location_name":  locMap[locId],
				"reference":      r.GetString("reference"),
				"note":           r.GetString("note"),
				"created":        r.GetString("created"),
			})
		}

		return e.JSON(http.StatusOK, result)
	}
}
