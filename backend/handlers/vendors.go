package handlers

import (
	"net/http"
	"strings"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

type VendorUpsertRequest struct {
	Name    string `json:"name"`
	Phone   string `json:"phone"`
	Address string `json:"address"`
	Note    string `json:"note"`
}

func vendorToMap(r *core.Record) map[string]any {
	return map[string]any{
		"id":      r.Id,
		"name":    r.GetString("name"),
		"phone":   r.GetString("phone"),
		"address": r.GetString("address"),
		"note":    r.GetString("note"),
		"created": r.GetString("created"),
	}
}

// ListVendors returns all vendors sorted by name.
func ListVendors(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		records, err := app.FindRecordsByFilter("vendors", "id != ''", "name", 0, 0)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		result := make([]map[string]any, 0, len(records))
		for _, r := range records {
			result = append(result, vendorToMap(r))
		}
		return e.JSON(http.StatusOK, result)
	}
}

// CreateVendor creates a vendor record.
func CreateVendor(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var req VendorUpsertRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if strings.TrimSpace(req.Name) == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "vendor name is required"})
		}
		col, err := app.FindCollectionByNameOrId("vendors")
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		rec := core.NewRecord(col)
		rec.Set("name", strings.TrimSpace(req.Name))
		rec.Set("phone", req.Phone)
		rec.Set("address", req.Address)
		rec.Set("note", req.Note)
		if err := app.Save(rec); err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusCreated, vendorToMap(rec))
	}
}

// UpdateVendor updates a vendor's fields.
func UpdateVendor(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")
		rec, err := app.FindRecordById("vendors", id)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "vendor not found"})
		}
		var req VendorUpsertRequest
		if err := e.BindBody(&req); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		if strings.TrimSpace(req.Name) == "" {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "vendor name is required"})
		}
		rec.Set("name", strings.TrimSpace(req.Name))
		rec.Set("phone", req.Phone)
		rec.Set("address", req.Address)
		rec.Set("note", req.Note)
		if err := app.Save(rec); err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, vendorToMap(rec))
	}
}

// DeleteVendor deletes a vendor, blocked if any stock batch references it.
func DeleteVendor(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		id := e.Request.PathValue("id")
		rec, err := app.FindRecordById("vendors", id)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "vendor not found"})
		}
		var batchCount int
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM stock_batches WHERE vendor = {:id}").
			Bind(dbx.Params{"id": id}).Row(&batchCount); err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		if batchCount > 0 {
			return e.JSON(http.StatusUnprocessableEntity, map[string]string{
				"message": "Cannot delete a vendor that has purchase batches. Batches keep the vendor history.",
			})
		}
		if err := app.Delete(rec); err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		return e.JSON(http.StatusOK, map[string]string{"status": "ok"})
	}
}
