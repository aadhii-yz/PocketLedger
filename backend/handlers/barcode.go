package handlers

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/aadhii-yz/PocketLedger/backend/services"
	"github.com/pocketbase/pocketbase/core"
)

func GetBarcode(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		product, err := app.FindRecordById("products", e.Request.PathValue("productId"))
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "product not found"})
		}
		barcode := product.GetString("barcode")
		if barcode == "" {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "no barcode assigned"})
		}
		png, err := services.GenerateBarcodePNG(barcode)
		if err != nil {
			return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
		}
		e.Response.Header().Set("Content-Type", "image/png")
		e.Response.WriteHeader(http.StatusOK)
		_, err = e.Response.Write(png)
		return err
	}
}
func GenerateBarcode(app core.App) func(*core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		var body struct {
			ProductID string `json:"product_id"`
			Value     string `json:"value"`
		}
		if err := e.BindBody(&body); err != nil {
			return e.JSON(http.StatusBadRequest, map[string]string{"message": "invalid request body"})
		}
		product, err := app.FindRecordById("products", body.ProductID)
		if err != nil {
			return e.JSON(http.StatusNotFound, map[string]string{"message": "product not found"})
		}
		if existing := product.GetString("barcode"); existing != "" {
			return e.JSON(http.StatusOK, map[string]any{
				"barcode": existing,
				"product": product.Id,
				"png_url": fmt.Sprintf("/api/custom/barcode/%s", product.Id),
			})
		}
		barcodeValue := body.Value
		if barcodeValue == "" {
			// Retry loop: handles barcode unique-constraint collisions under concurrency.
			maxRetries := 5
			for retry := 0; retry < maxRetries; retry++ {
				var maxBarcode int
				if err := app.DB().NewQuery("SELECT COALESCE(MAX(CAST(barcode AS INTEGER)), 0) FROM products WHERE barcode != ''").Row(&maxBarcode); err != nil {
					return e.JSON(http.StatusInternalServerError, map[string]string{"message": "failed to get max barcode"})
				}
				barcodeValue = fmt.Sprintf("%010d", maxBarcode+1)
				product.Set("barcode", barcodeValue)
				if err := app.Save(product); err != nil {
					if strings.Contains(err.Error(), "idx_products_barcode") || strings.Contains(err.Error(), "UNIQUE constraint") {
						continue
					}
					return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
				}
				break // success
			}
			if barcodeValue == "" {
				return e.JSON(http.StatusInternalServerError, map[string]string{"message": "failed to generate unique barcode after retries"})
			}
		} else {
			product.Set("barcode", barcodeValue)
			if err := app.Save(product); err != nil {
				return e.JSON(http.StatusInternalServerError, map[string]string{"message": err.Error()})
			}
		}
		return e.JSON(http.StatusOK, map[string]any{
			"barcode": barcodeValue,
			"product": product.Id,
			"png_url": fmt.Sprintf("/api/custom/barcode/%s", product.Id),
		})
	}
}
