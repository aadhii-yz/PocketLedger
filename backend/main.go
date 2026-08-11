package main

import (
	"log"
	"os"

	"github.com/aadhii-yz/PocketLedger/backend/collections"
	"github.com/aadhii-yz/PocketLedger/backend/handlers"
	"github.com/aadhii-yz/PocketLedger/backend/middleware"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

func main() {
	app := pocketbase.New()

	// New products are active by default — is_active only turns false via the
	// soft delete below. The products form never sends it, so default it when
	// the create request omits it.
	app.OnRecordCreateRequest("products").BindFunc(func(e *core.RecordRequestEvent) error {
		info, err := e.RequestInfo()
		if err != nil {
			return err
		}
		if _, ok := info.Body["is_active"]; !ok {
			e.Record.Set("is_active", true)
		}
		return e.Next()
	})

	// Product deletion is a soft delete whenever the product is referenced by
	// data that must keep history (stock, movements, bills, returns, transfers):
	// the record is flagged is_active = false instead of being removed, so
	// revenue and audit data stay correct. Unreferenced products are
	// hard-deleted. Soft-deleted products are hidden from active lists via
	// is_active filters; they still resolve for history/stats lookups.
	app.OnRecordDelete("products").BindFunc(func(e *core.RecordEvent) error {
		id := e.Record.Id
		referenced := false
		for _, table := range []string{"stock", "stock_movements", "bill_items", "bill_return_items", "stock_transfer_items"} {
			var count int
			if err := app.DB().NewQuery("SELECT COUNT(*) FROM " + table + " WHERE product = {:id}").
				Bind(dbx.Params{"id": id}).Row(&count); err != nil {
				return err
			}
			if count > 0 {
				referenced = true
				break
			}
		}
		if !referenced {
			// Nothing references it: allow the hard delete.
			return e.Next()
		}
		// Soft delete — skip the rest of the chain so the record is kept.
		e.Record.Set("is_active", false)
		if err := app.Save(e.Record); err != nil {
			return err
		}
		return nil
	})

	// Prevent deleting vendors that are still referenced by purchase batches.
	app.OnRecordDelete("vendors").BindFunc(func(e *core.RecordEvent) error {
		id := e.Record.Id
		var batchCount int
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM stock_batches WHERE vendor = {:id}").Bind(dbx.Params{"id": id}).Row(&batchCount); err != nil {
			return err
		}
		if batchCount > 0 {
			return apis.NewBadRequestError("Cannot delete a vendor that has purchase batches.", nil)
		}
		return e.Next()
	})

	// Prevent deleting locations that are still referenced by stock, bills, or transfers.
	app.OnRecordDelete("locations").BindFunc(func(e *core.RecordEvent) error {
		id := e.Record.Id
		var stockCount, billCount, transferCount int
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM stock WHERE location = {:id}").Bind(dbx.Params{"id": id}).Row(&stockCount); err != nil {
			return err
		}
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM bills WHERE shop = {:id}").Bind(dbx.Params{"id": id}).Row(&billCount); err != nil {
			return err
		}
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM stock_transfers WHERE from_location = {:id} OR to_location = {:id}").Bind(dbx.Params{"id": id}).Row(&transferCount); err != nil {
			return err
		}
		if stockCount+billCount+transferCount > 0 {
			return apis.NewBadRequestError("Cannot delete a location that has associated stock, bills, or transfers.", nil)
		}
		return e.Next()
	})

	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		if err := collections.CreateCollections(app); err != nil {
			return err
		}

		// Prune system_logs older than 90 days.
		app.DB().NewQuery("DELETE FROM system_logs WHERE created < datetime('now', '-90 days')").Execute()

		// All custom routes live under /api/custom and require auth.
		g := se.Router.Group("/api/custom")
		g.Bind(apis.RequireAuth())

		// Barcode
		g.GET("/barcode/{productId}", handlers.GetBarcode(app))
		g.POST("/barcode/generate", handlers.GenerateBarcode(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))

		// Billing — atomic: bill + bill_items + stock deduction in one tx
		g.POST("/bills/create", handlers.CreateBill(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "pos"))
		g.POST("/bills/delete/{id}", handlers.DeleteBill(app)).
			BindFunc(middleware.RequireRole("admin", "manager"))
		g.POST("/bills/return", handlers.ReturnBill(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "pos"))

		// Locations
		g.GET("/locations", handlers.ListLocations(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "pos", "stock_entry"))
		g.POST("/locations", handlers.CreateLocation(app)).
			BindFunc(middleware.RequireRole("admin", "manager"))
		g.PATCH("/locations/{id}", handlers.UpdateLocation(app)).
			BindFunc(middleware.RequireRole("admin", "manager"))

		// Stock
		g.POST("/stock/adjust", handlers.AdjustStock(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/stock/alerts", handlers.StockAlerts(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/stock/threshold", handlers.UpdateStockThreshold(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/stock/movements", handlers.StockMovements(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))

		// Purchase batches — multi-product stock entry, grouped per vendor purchase
		g.POST("/stock/batches/create", handlers.CreateBatch(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/stock/batches", handlers.ListBatches(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/stock/batches/next-number", handlers.NextBatchNumberPreview(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/stock/batches/{id}", handlers.BatchDetail(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))

		// Vendors
		g.GET("/vendors", handlers.ListVendors(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/vendors", handlers.CreateVendor(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.PATCH("/vendors/{id}", handlers.UpdateVendor(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.DELETE("/vendors/{id}", handlers.DeleteVendor(app)).
			BindFunc(middleware.RequireRole("admin"))

		// Transfers
		g.GET("/transfers", handlers.ListTransfers(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.GET("/transfers/{id}", handlers.GetTransfer(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/transfers/create", handlers.CreateTransfer(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/transfers/{id}/complete", handlers.CompleteTransfer(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/transfers/{id}/cancel", handlers.CancelTransfer(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))
		g.POST("/transfers/{id}/delete", handlers.DeleteTransfer(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "stock_entry"))

		// Stats
		g.GET("/stats/dashboard", handlers.Dashboard(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "pos", "stock_entry"))

		// Users (email visibility bypass for non-superuser API requests)
		g.GET("/users", handlers.ListUsers(app)).
			BindFunc(middleware.RequireRole("admin", "manager"))

		// System Logs
		g.POST("/logs", handlers.CreateLog(app)).
			BindFunc(middleware.RequireRole("admin", "manager", "pos", "stock_entry"))
		g.GET("/logs", handlers.GetLogs(app)).
			BindFunc(middleware.RequireRole("admin"))

		// Frontend as Static site
		se.Router.GET("/{path...}", apis.Static(os.DirFS("./pb_public"), true))

		return se.Next()
	})

	if err := app.Start(); err != nil {
		log.Fatal(err)
	}
}
