package collections

import (
	"strings"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

func CreateCollections(app core.App) error {
	for _, fn := range []func(core.App) error{
		ensureLocations,
		ensureUsersExtended,
		ensureCategories,
		ensureProducts,
		ensureStock,
		ensureVendors,
		ensureStockBatches,
		ensureStockMovements,
		ensureBills,
		ensureBillItems,
		ensureBillReturns,
		ensureBillReturnItems,
		ensureSystemLogs,
		ensureStockTransfers,
		ensureStockTransferItems,
		ensurePrintSettings,
	} {
		if err := fn(app); err != nil {
			return err
		}
	}
	return EnsureDefaultLocations(app)
}

// Helper function
func colId(app core.App, name string) string {
	col, err := app.FindCollectionByNameOrId(name)
	if err != nil || col == nil {
		return ""
	}
	return col.Id
}

func ensureLocations(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("locations"); err == nil {
		return nil
	}
	col := core.NewBaseCollection("locations")
	col.ListRule = new("@request.auth.id != ''")
	col.ViewRule = new("@request.auth.id != ''")
	col.CreateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
	col.UpdateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "name", Required: true})
	col.Fields.Add(&core.SelectField{
		Name:      "type",
		MaxSelect: 1,
		Values:    []string{"warehouse", "shop"},
	})
	col.Fields.Add(&core.TextField{Name: "address"})
	col.Fields.Add(&core.TextField{Name: "phone"})
	col.Fields.Add(&core.BoolField{Name: "is_active"})
	return app.Save(col)
}

func ensureUsersExtended(app core.App) error {
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		return err
	}

	apiRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	col.ListRule = &apiRule
	col.ViewRule = &apiRule
	col.CreateRule = &apiRule
	col.UpdateRule = &apiRule
	col.DeleteRule = &apiRule

	changed := false

	manageRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	if col.ManageRule == nil || *col.ManageRule != manageRule {
		col.ManageRule = &manageRule
		changed = true
	}

	if col.Fields.GetByName("role") == nil {
		col.Fields.Add(&core.SelectField{
			Name:      "role",
			Required:  true,
			MaxSelect: 1,
			Values:    []string{"admin", "manager", "pos", "stock_entry"},
		})
		changed = true
	}

	if col.Fields.GetByName("assigned_shop") == nil {
		col.Fields.Add(&core.RelationField{
			Name:         "assigned_shop",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		changed = true
	}

	if !changed {
		return nil
	}
	return app.Save(col)
}

func ensureCategories(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("categories"); err == nil {
		return nil
	}
	col := core.NewBaseCollection("categories")
	col.ListRule = new("@request.auth.id != ''")
	col.ViewRule = new("@request.auth.id != ''")
	col.CreateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'")
	col.UpdateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "name", Required: true})
	col.Fields.Add(&core.TextField{Name: "description"})
	return app.Save(col)
}

func ensureProducts(app core.App) error {
	editRole := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
	col, err := app.FindCollectionByNameOrId("products")
	if err != nil {
		// Fresh install.
		col = core.NewBaseCollection("products")
		col.ListRule = new("@request.auth.id != ''")
		col.ViewRule = new("@request.auth.id != ''")
		col.CreateRule = new(editRole)
		col.UpdateRule = new(editRole)
		col.DeleteRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'")
		col.Fields.Add(&core.TextField{Name: "name", Required: true})
		col.Fields.Add(&core.TextField{Name: "sku", Required: true})
		col.Fields.Add(&core.TextField{Name: "barcode"})
		col.Fields.Add(&core.RelationField{
			Name:         "category",
			CollectionId: colId(app, "categories"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.SelectField{
			Name:      "unit",
			MaxSelect: 1,
			Values:    []string{"piece", "kg", "litre", "box"},
		})
		col.Fields.Add(&core.NumberField{Name: "cost_price", Required: true})
		col.Fields.Add(&core.NumberField{Name: "selling_price", Required: true})
		col.Fields.Add(&core.NumberField{Name: "tax_rate"})
		col.Fields.Add(&core.JSONField{Name: "details"})
		col.Fields.Add(&core.FileField{Name: "image", MaxSelect: 1, MaxSize: 5242880})
		col.Fields.Add(&core.BoolField{Name: "is_active"})
		col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		col.Indexes = append(col.Indexes,
			"CREATE UNIQUE INDEX idx_products_sku ON {{products}} (sku)",
			"CREATE UNIQUE INDEX idx_products_barcode ON {{products}} (barcode) WHERE barcode != ''",
		)
		return app.Save(col)
	}

	// Upgrade path — add unique indexes if missing, update DeleteRule for stock_entry.
	changed := false

	newDeleteRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
	if col.DeleteRule == nil || *col.DeleteRule != newDeleteRule {
		col.DeleteRule = &newDeleteRule
		changed = true
	}

	hasSKUIdx, hasBarcodeIdx := false, false
	for _, idx := range col.Indexes {
		if strings.Contains(idx, "idx_products_sku") {
			hasSKUIdx = true
		}
		if strings.Contains(idx, "idx_products_barcode") {
			hasBarcodeIdx = true
		}
	}
	if !hasSKUIdx {
		col.Indexes = append(col.Indexes, "CREATE UNIQUE INDEX idx_products_sku ON {{products}} (sku)")
		changed = true
	}
	if !hasBarcodeIdx {
		col.Indexes = append(col.Indexes, "CREATE UNIQUE INDEX idx_products_barcode ON {{products}} (barcode) WHERE barcode != ''")
		changed = true
	}
	hasDetailsField := false
	for _, f := range col.Fields {
		if f.GetName() == "details" {
			hasDetailsField = true
			break
		}
	}
	if !hasDetailsField {
		col.Fields.Add(&core.JSONField{Name: "details"})
		changed = true
	}

	hasIsActiveField := false
	for _, f := range col.Fields {
		if f.GetName() == "is_active" {
			hasIsActiveField = true
			break
		}
	}
	if !hasIsActiveField {
		col.Fields.Add(&core.BoolField{Name: "is_active"})
		changed = true
	}

	hasCreatedField := false
	for _, f := range col.Fields {
		if f.GetName() == "created" {
			hasCreatedField = true
			break
		}
	}
	if !hasCreatedField {
		col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		changed = true
	}

	if !changed {
		return nil
	}
	if err := app.Save(col); err != nil {
		return err
	}
	// Back-fill created timestamps for existing rows.
	if !hasCreatedField {
		db := app.DB()
		if _, err := db.NewQuery(
			"UPDATE products SET created = datetime('now') WHERE created IS NULL OR created = ''",
		).Execute(); err != nil {
			return err
		}
	}
	// Existing products were all active before is_active existed.
	if !hasIsActiveField {
		db := app.DB()
		if _, err := db.NewQuery(
			"UPDATE products SET is_active = 1 WHERE is_active = 0 OR is_active IS NULL",
		).Execute(); err != nil {
			return err
		}
	}
	return nil
}

func ensureStock(app core.App) error {
	stockCol, err := app.FindCollectionByNameOrId("stock")
	if err != nil {
		editRole := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
		col := core.NewBaseCollection("stock")
		col.ListRule = new("@request.auth.id != ''")
		col.ViewRule = new("@request.auth.id != ''")
		col.CreateRule = new(editRole)
		col.UpdateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
		col.DeleteRule = new("@request.auth.role = 'admin'")
		col.Fields.Add(&core.RelationField{
			Name:         "product",
			Required:     true,
			CollectionId: colId(app, "products"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.RelationField{
			Name:         "location",
			Required:     true,
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.NumberField{Name: "quantity", Required: true})
		col.Fields.Add(&core.NumberField{Name: "low_stock_threshold"})
		col.Indexes = append(col.Indexes,
			"CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_product_location ON {{stock}} (product, location)",
		)
		return app.Save(col)
	}

	// Upgrade path — add location if missing (Required: false to avoid breaking existing rows).
	changed := false
	if stockCol.Fields.GetByName("location") == nil {
		stockCol.Fields.Add(&core.RelationField{
			Name:         "location",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		changed = true
	}
	newStockUpdateRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	if stockCol.UpdateRule == nil || *stockCol.UpdateRule != newStockUpdateRule {
		stockCol.UpdateRule = &newStockUpdateRule
		changed = true
	}
	hasStockIdx := false
	for _, idx := range stockCol.Indexes {
		if strings.Contains(idx, "idx_stock_product_location") {
			hasStockIdx = true
		}
	}
	if !hasStockIdx {
		stockCol.Indexes = append(stockCol.Indexes, "CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_product_location ON {{stock}} (product, location)")
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(stockCol)
}

func ensureVendors(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("vendors"); err == nil {
		return nil
	}
	stockRole := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
	col := core.NewBaseCollection("vendors")
	col.ListRule = new(stockRole)
	col.ViewRule = new(stockRole)
	col.CreateRule = new(stockRole)
	col.UpdateRule = new(stockRole)
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "name", Required: true})
	col.Fields.Add(&core.TextField{Name: "phone"})
	col.Fields.Add(&core.TextField{Name: "address"})
	col.Fields.Add(&core.TextField{Name: "note"})
	col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
	return app.Save(col)
}

func ensureStockBatches(app core.App) error {
	col, err := app.FindCollectionByNameOrId("stock_batches")
	if err == nil {
		// Upgrade path: ensure indexes exist.
		changed := false
		hasNumIdx := false
		hasLocIdx := false
		for _, idx := range col.Indexes {
			if strings.Contains(idx, "idx_batches_number") {
				hasNumIdx = true
			}
			if strings.Contains(idx, "idx_batches_location_created") {
				hasLocIdx = true
			}
		}
		if !hasNumIdx {
			col.Indexes = append(col.Indexes, "CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_number ON {{stock_batches}} (batch_number)")
			changed = true
		}
		if !hasLocIdx {
			col.Indexes = append(col.Indexes, "CREATE INDEX IF NOT EXISTS idx_batches_location_created ON {{stock_batches}} (location, created DESC)")
			changed = true
		}
		if changed {
			return app.Save(col)
		}
		return nil
	}
	// Fresh install.
	stockRole := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
	col = core.NewBaseCollection("stock_batches")
	col.ListRule = new(stockRole)
	col.ViewRule = new(stockRole)
	col.CreateRule = new(stockRole)
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "batch_number", Required: true})
	col.Fields.Add(&core.RelationField{
		Name:         "vendor",
		CollectionId: colId(app, "vendors"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "location",
		Required:     true,
		CollectionId: colId(app, "locations"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.TextField{Name: "note"})
	col.Fields.Add(&core.NumberField{Name: "item_count", Required: true})
	col.Fields.Add(&core.NumberField{Name: "total_quantity", Required: true})
	col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
	col.Indexes = append(col.Indexes,
		"CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_number ON {{stock_batches}} (batch_number)",
		"CREATE INDEX IF NOT EXISTS idx_batches_location_created ON {{stock_batches}} (location, created DESC)",
	)
	return app.Save(col)
}

func ensureStockMovements(app core.App) error {
	movCol, err := app.FindCollectionByNameOrId("stock_movements")
	if err != nil {
		// Fresh install.
		viewRole := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
		col := core.NewBaseCollection("stock_movements")
		col.ListRule = new(viewRole)
		col.ViewRule = new(viewRole)
		col.CreateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'")
		col.UpdateRule = new("@request.auth.role = 'admin'")
		col.DeleteRule = new("@request.auth.role = 'admin'")
		col.Fields.Add(&core.RelationField{
			Name:         "product",
			Required:     true,
			CollectionId: colId(app, "products"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.RelationField{
			Name:         "location",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.SelectField{
			Name:      "type",
			Required:  true,
			MaxSelect: 1,
			Values:    []string{"purchase", "sale", "adjustment", "transfer_in", "transfer_out", "return"},
		})
		col.Fields.Add(&core.NumberField{Name: "quantity", Required: true})
		col.Fields.Add(&core.TextField{Name: "reference"})
		col.Fields.Add(&core.TextField{Name: "note"})
		col.Fields.Add(&core.RelationField{
			Name:         "batch",
			CollectionId: colId(app, "stock_batches"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		col.Indexes = append(col.Indexes,
			"CREATE INDEX IF NOT EXISTS idx_movements_product_location ON {{stock_movements}} (product, location DESC)",
		)
		return app.Save(col)
	}

	// Upgrade path.
	changed := false

	if movCol.Fields.GetByName("created") == nil {
		movCol.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		changed = true
	}

	if movCol.Fields.GetByName("location") == nil {
		movCol.Fields.Add(&core.RelationField{
			Name:         "location",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		changed = true
	}

	if movCol.Fields.GetByName("batch") == nil {
		movCol.Fields.Add(&core.RelationField{
			Name:         "batch",
			CollectionId: colId(app, "stock_batches"),
			MaxSelect:    1,
		})
		changed = true
	}

	if typeField := movCol.Fields.GetByName("type"); typeField != nil {
		if sf, ok := typeField.(*core.SelectField); ok {
			existing := make(map[string]bool, len(sf.Values))
			for _, v := range sf.Values {
				existing[v] = true
			}
			for _, v := range []string{"transfer_in", "transfer_out", "return"} {
				if !existing[v] {
					sf.Values = append(sf.Values, v)
					changed = true
				}
			}
		}
	}

	newMovCreateRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'stock_entry'"
	if movCol.CreateRule == nil || *movCol.CreateRule != newMovCreateRule {
		movCol.CreateRule = &newMovCreateRule
		changed = true
	}
	hasMovIdx := false
	for _, idx := range movCol.Indexes {
		if strings.Contains(idx, "idx_movements_product_location") {
			hasMovIdx = true
		}
	}
	if !hasMovIdx {
		movCol.Indexes = append(movCol.Indexes, "CREATE INDEX IF NOT EXISTS idx_movements_product_location ON {{stock_movements}} (product, location DESC)")
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(movCol)
}

func ensureBills(app core.App) error {
	billsCol, err := app.FindCollectionByNameOrId("bills")
	if err != nil {
		// Fresh install.
		viewRule := "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'manager' || created_by = @request.auth.id)"
		col := core.NewBaseCollection("bills")
		col.ListRule = new(viewRule)
		col.ViewRule = new(viewRule)
		col.CreateRule = new("@request.auth.id != '' && (@request.auth.role != 'pos' || shop = @request.auth.assigned_shop)")
		col.UpdateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
		col.DeleteRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager'")
		col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		col.Fields.Add(&core.TextField{Name: "bill_number", Required: true})
		col.Fields.Add(&core.RelationField{
			Name:         "shop",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.TextField{Name: "customer_name"})
		col.Fields.Add(&core.TextField{Name: "customer_phone"})
		col.Fields.Add(&core.JSONField{Name: "items"})
		col.Fields.Add(&core.NumberField{Name: "subtotal", Required: true})
		col.Fields.Add(&core.NumberField{Name: "tax_total"})
		col.Fields.Add(&core.NumberField{Name: "discount"})
		col.Fields.Add(&core.NumberField{Name: "grand_total", Required: true})
		col.Fields.Add(&core.SelectField{
			Name:      "payment_method",
			MaxSelect: 1,
			Values:    []string{"cash", "card", "upi", "credit"},
		})
		col.Fields.Add(&core.SelectField{
			Name:      "payment_status",
			MaxSelect: 1,
			Values:    []string{"paid", "pending", "partial"},
		})
		col.Fields.Add(&core.RelationField{
			Name:         "created_by",
			CollectionId: colId(app, "users"),
			MaxSelect:    1,
		})
		col.Fields.Add(&core.TextField{Name: "notes"})
		col.Indexes = append(col.Indexes,
			"CREATE INDEX IF NOT EXISTS idx_bills_shop_created ON {{bills}} (shop, created DESC)",
			"CREATE UNIQUE INDEX IF NOT EXISTS idx_bills_number ON {{bills}} (bill_number)",
		)
		return app.Save(col)
	}

	// Upgrade path.
	changed := false

	if billsCol.Fields.GetByName("created") == nil {
		billsCol.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
		changed = true
	}

	if billsCol.Fields.GetByName("shop") == nil {
		billsCol.Fields.Add(&core.RelationField{
			Name:         "shop",
			CollectionId: colId(app, "locations"),
			MaxSelect:    1,
		})
		changed = true
	}

	if pmField := billsCol.Fields.GetByName("payment_method"); pmField != nil {
		if sf, ok := pmField.(*core.SelectField); ok {
			existing := make(map[string]bool, len(sf.Values))
			for _, v := range sf.Values {
				existing[v] = true
			}
			if !existing["credit"] {
				sf.Values = append(sf.Values, "credit")
				changed = true
			}
		}
	}

	newBillsCreateRule := "@request.auth.id != '' && (@request.auth.role != 'pos' || shop = @request.auth.assigned_shop)"
	if billsCol.CreateRule == nil || *billsCol.CreateRule != newBillsCreateRule {
		billsCol.CreateRule = &newBillsCreateRule
		changed = true
	}
	hasBillsIdx := false
	for _, idx := range billsCol.Indexes {
		if strings.Contains(idx, "idx_bills_shop_created") {
			hasBillsIdx = true
		}
	}
	if !hasBillsIdx {
		billsCol.Indexes = append(billsCol.Indexes, "CREATE INDEX IF NOT EXISTS idx_bills_shop_created ON {{bills}} (shop, created DESC)")
		changed = true
	}
	if !changed {
		return nil
	}
	return app.Save(billsCol)
}

func ensureBillItems(app core.App) error {
	col, err := app.FindCollectionByNameOrId("bill_items")
	if err == nil {
		// Upgrade path: tighten createRule + add discount snapshot fields.
		changed := false
		newRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'pos'"
		if col.CreateRule == nil || *col.CreateRule != newRule {
			col.CreateRule = &newRule
			changed = true
		}
		if col.Fields.GetByName("discount_percent") == nil {
			col.Fields.Add(&core.NumberField{Name: "discount_percent"})
			changed = true
		}
		if col.Fields.GetByName("discount_amount") == nil {
			col.Fields.Add(&core.NumberField{Name: "discount_amount"})
			changed = true
		}
		if !changed {
			return nil
		}
		return app.Save(col)
	}
	// Fresh install.
	col = core.NewBaseCollection("bill_items")
	col.ListRule = new("@request.auth.id != ''")
	col.ViewRule = new("@request.auth.id != ''")
	col.CreateRule = new("@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'pos'")
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.RelationField{
		Name:         "bill",
		Required:     true,
		CollectionId: colId(app, "bills"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "product",
		CollectionId: colId(app, "products"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.TextField{Name: "product_name", Required: true})
	col.Fields.Add(&core.NumberField{Name: "quantity", Required: true})
	col.Fields.Add(&core.NumberField{Name: "unit_price", Required: true})
	col.Fields.Add(&core.NumberField{Name: "tax_rate"})
	col.Fields.Add(&core.NumberField{Name: "discount_percent"})
	col.Fields.Add(&core.NumberField{Name: "discount_amount"})
	col.Fields.Add(&core.NumberField{Name: "line_total", Required: true})
	return app.Save(col)
}

func ensureBillReturns(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("bill_returns"); err == nil {
		return nil
	}
	editRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'pos'"
	col := core.NewBaseCollection("bill_returns")
	col.ListRule = new("@request.auth.id != ''")
	col.ViewRule = new("@request.auth.id != ''")
	col.CreateRule = new(editRule)
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
	col.Fields.Add(&core.RelationField{
		Name:         "bill",
		Required:     true,
		CollectionId: colId(app, "bills"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "shop",
		Required:     true,
		CollectionId: colId(app, "locations"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.SelectField{
		Name:      "payment_method",
		MaxSelect: 1,
		Values:    []string{"cash", "card", "upi", "credit"},
	})
	col.Fields.Add(&core.NumberField{Name: "refund_total", Required: true})
	col.Fields.Add(&core.RelationField{
		Name:         "created_by",
		CollectionId: colId(app, "users"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.TextField{Name: "note"})
	col.Indexes = append(col.Indexes,
		"CREATE INDEX IF NOT EXISTS idx_bill_returns_created ON {{bill_returns}} (created DESC)",
	)
	return app.Save(col)
}

func ensureBillReturnItems(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("bill_return_items"); err == nil {
		return nil
	}
	editRule := "@request.auth.role = 'admin' || @request.auth.role = 'manager' || @request.auth.role = 'pos'"
	col := core.NewBaseCollection("bill_return_items")
	col.ListRule = new("@request.auth.id != ''")
	col.ViewRule = new("@request.auth.id != ''")
	col.CreateRule = new(editRule)
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
	col.Fields.Add(&core.RelationField{
		Name:         "bill_return",
		Required:     true,
		CollectionId: colId(app, "bill_returns"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "bill",
		Required:     true,
		CollectionId: colId(app, "bills"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "bill_item",
		Required:     true,
		CollectionId: colId(app, "bill_items"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "product",
		CollectionId: colId(app, "products"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.TextField{Name: "product_name", Required: true})
	col.Fields.Add(&core.NumberField{Name: "quantity", Required: true})
	col.Fields.Add(&core.NumberField{Name: "unit_price", Required: true})
	col.Fields.Add(&core.NumberField{Name: "tax_rate"})
	col.Fields.Add(&core.NumberField{Name: "discount_percent"})
	col.Fields.Add(&core.NumberField{Name: "discount_amount"})
	col.Fields.Add(&core.NumberField{Name: "line_total", Required: true})
	col.Fields.Add(&core.NumberField{Name: "tax_amount"})
	col.Fields.Add(&core.NumberField{Name: "refund_amount", Required: true})
	col.Indexes = append(col.Indexes,
		"CREATE INDEX IF NOT EXISTS idx_bill_return_items_bill ON {{bill_return_items}} (bill)",
	)
	return app.Save(col)
}

func ensureSystemLogs(app core.App) error {
	col, err := app.FindCollectionByNameOrId("system_logs")
	if err == nil {
		// Upgrade path: add index if missing.
		for _, idx := range col.Indexes {
			if strings.Contains(idx, "idx_logs_created") {
				return nil
			}
		}
		col.Indexes = append(col.Indexes, "CREATE INDEX IF NOT EXISTS idx_logs_created ON {{system_logs}} (created DESC)")
		return app.Save(col)
	}
	// Fresh install.
	col = core.NewBaseCollection("system_logs")
	col.ListRule = new("@request.auth.role = 'admin'")
	col.ViewRule = new("@request.auth.role = 'admin'")
	col.CreateRule = new("@request.auth.id != ''")
	col.UpdateRule = nil
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.AutodateField{Name: "created", OnCreate: true})
	col.Fields.Add(&core.SelectField{
		Name:      "level",
		Required:  true,
		MaxSelect: 1,
		Values:    []string{"INFO", "WARNING", "ERROR"},
	})
	col.Fields.Add(&core.TextField{Name: "message", Required: true})
	col.Fields.Add(&core.NumberField{Name: "status_code"})
	col.Fields.Add(&core.TextField{Name: "details"})
	col.Fields.Add(&core.SelectField{
		Name:      "source",
		MaxSelect: 1,
		Values:    []string{"billing", "stock", "auth", "system"},
	})
	col.Fields.Add(&core.TextField{Name: "user_id"})
	col.Indexes = append(col.Indexes, "CREATE INDEX IF NOT EXISTS idx_logs_created ON {{system_logs}} (created DESC)")
	return app.Save(col)
}

func ensureStockTransfers(app core.App) error {
	transferCol, err := app.FindCollectionByNameOrId("stock_transfers")
	if err == nil {
		// Upgrade path: add unique index on transfer_number if missing.
		changed := false
		hasIdx := false
		for _, idx := range transferCol.Indexes {
			if strings.Contains(idx, "idx_transfers_number") {
				hasIdx = true
				break
			}
		}
		if !hasIdx {
			transferCol.Indexes = append(transferCol.Indexes, "CREATE UNIQUE INDEX IF NOT EXISTS idx_transfers_number ON {{stock_transfers}} (transfer_number)")
			changed = true
		}
		if transferCol.Fields.GetByName("batch_ids") == nil {
			transferCol.Fields.Add(&core.RelationField{
				Name:         "batch_ids",
				CollectionId: colId(app, "stock_batches"),
				MaxSelect:    999,
			})
			changed = true
		}
		if changed {
			return app.Save(transferCol)
		}
		return nil
	}
	adminManager := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	col := core.NewBaseCollection("stock_transfers")
	col.ListRule = new(adminManager)
	col.ViewRule = new(adminManager)
	col.CreateRule = new(adminManager)
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "transfer_number", Required: true})
	col.Fields.Add(&core.AutodateField{
		Name:     "created",
		OnCreate: true,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "from_location",
		Required:     true,
		CollectionId: colId(app, "locations"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "to_location",
		Required:     true,
		CollectionId: colId(app, "locations"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.SelectField{
		Name:      "status",
		Required:  true,
		MaxSelect: 1,
		Values:    []string{"pending", "completed", "cancelled"},
	})
	col.Fields.Add(&core.TextField{Name: "notes"})
	col.Fields.Add(&core.RelationField{
		Name:         "batch_ids",
		CollectionId: colId(app, "stock_batches"),
		MaxSelect:    999,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "created_by",
		CollectionId: colId(app, "users"),
		MaxSelect:    1,
	})
	return app.Save(col)
}

func ensureStockTransferItems(app core.App) error {
	if _, err := app.FindCollectionByNameOrId("stock_transfer_items"); err == nil {
		return nil
	}
	adminManager := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	col := core.NewBaseCollection("stock_transfer_items")
	col.ListRule = new(adminManager)
	col.ViewRule = new(adminManager)
	col.CreateRule = new(adminManager)
	col.UpdateRule = new("@request.auth.role = 'admin'")
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.RelationField{
		Name:         "transfer",
		Required:     true,
		CollectionId: colId(app, "stock_transfers"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.RelationField{
		Name:         "product",
		CollectionId: colId(app, "products"),
		MaxSelect:    1,
	})
	col.Fields.Add(&core.TextField{Name: "product_name", Required: true})
	col.Fields.Add(&core.NumberField{Name: "quantity", Required: true})
	col.Fields.Add(&core.TextField{Name: "note"})
	return app.Save(col)
}

func ensurePrintSettings(app core.App) error {
	col, err := app.FindCollectionByNameOrId("print_settings")
	if err == nil {
		changed := false
		if col.Fields.GetByName("receipt_printer") == nil {
			col.Fields.Add(&core.TextField{Name: "receipt_printer"})
			changed = true
		}
		if col.Fields.GetByName("label_printer") == nil {
			col.Fields.Add(&core.TextField{Name: "label_printer"})
			changed = true
		}
		if col.Fields.GetByName("label_template") == nil {
			col.Fields.Add(&core.TextField{Name: "label_template"})
			changed = true
		}
		if col.Fields.GetByName("logo") == nil {
			col.Fields.Add(&core.FileField{Name: "logo", MaxSelect: 1, MaxSize: 524288}) // 512 KB
			changed = true
		}
		if !changed {
			return nil
		}
		return app.Save(col)
	}
	authOnly := "@request.auth.id != ''"
	adminManager := "@request.auth.role = 'admin' || @request.auth.role = 'manager'"
	col = core.NewBaseCollection("print_settings")
	col.ListRule = &authOnly
	col.ViewRule = &authOnly
	col.CreateRule = &adminManager
	col.UpdateRule = &adminManager
	col.DeleteRule = new("@request.auth.role = 'admin'")
	col.Fields.Add(&core.TextField{Name: "shop_name"})
	col.Fields.Add(&core.TextField{Name: "shop_address"})
	col.Fields.Add(&core.TextField{Name: "shop_phone"})
	col.Fields.Add(&core.TextField{Name: "gst_number"})
	col.Fields.Add(&core.TextField{Name: "receipt_footer"})
	col.Fields.Add(&core.BoolField{Name: "show_customer_info"})
	col.Fields.Add(&core.BoolField{Name: "show_tax_breakdown"})
	col.Fields.Add(&core.BoolField{Name: "barcode_show_sku"})
	col.Fields.Add(&core.BoolField{Name: "barcode_show_price"})
	col.Fields.Add(&core.TextField{Name: "receipt_printer"})
	col.Fields.Add(&core.TextField{Name: "label_printer"})
	col.Fields.Add(&core.TextField{Name: "label_template"})
	col.Fields.Add(&core.FileField{Name: "logo", MaxSelect: 1, MaxSize: 524288}) // 512 KB
	return app.Save(col)
}

func EnsureDefaultLocations(app core.App) error {
	// Step 1: find or create Central Warehouse.
	warehouseRecords, err := app.FindRecordsByFilter(
		"locations", "type = 'warehouse' && name = 'Central Warehouse'", "", 1, 0,
	)
	if err != nil {
		return err
	}
	var warehouseId string
	if len(warehouseRecords) > 0 {
		warehouseId = warehouseRecords[0].Id
	} else {
		locCol, err := app.FindCollectionByNameOrId("locations")
		if err != nil {
			return err
		}
		wh := core.NewRecord(locCol)
		wh.Set("name", "Central Warehouse")
		wh.Set("type", "warehouse")
		wh.Set("is_active", true)
		if err := app.Save(wh); err != nil {
			return err
		}
		warehouseId = wh.Id
	}

	// Step 2: find or create Main Shop.
	shopRecords, err := app.FindRecordsByFilter(
		"locations", "type = 'shop' && name = 'Main Shop'", "", 1, 0,
	)
	if err != nil {
		return err
	}
	var shopId string
	if len(shopRecords) > 0 {
		shopId = shopRecords[0].Id
	} else {
		locCol, err := app.FindCollectionByNameOrId("locations")
		if err != nil {
			return err
		}
		sh := core.NewRecord(locCol)
		sh.Set("name", "Main Shop")
		sh.Set("type", "shop")
		sh.Set("is_active", true)
		if err := app.Save(sh); err != nil {
			return err
		}
		shopId = sh.Id
	}

	db := app.DB()

	// Step 3: back-fill stock.location.
	if _, err := db.NewQuery(
		"UPDATE stock SET location = {:loc} WHERE location = '' OR location IS NULL",
	).Bind(dbx.Params{"loc": warehouseId}).Execute(); err != nil {
		return err
	}

	// Step 4: back-fill bills.shop.
	if _, err := db.NewQuery(
		"UPDATE bills SET shop = {:shop} WHERE shop = '' OR shop IS NULL",
	).Bind(dbx.Params{"shop": shopId}).Execute(); err != nil {
		return err
	}

	// Step 4b: back-fill bills.created for rows that have no timestamp.
	if _, err := db.NewQuery(
		"UPDATE bills SET created = datetime('now') WHERE created IS NULL OR created = ''",
	).Execute(); err != nil {
		return err
	}

	// Step 5: back-fill stock_movements.location.
	if _, err := db.NewQuery(
		"UPDATE stock_movements SET location = {:loc} WHERE location = '' OR location IS NULL",
	).Bind(dbx.Params{"loc": warehouseId}).Execute(); err != nil {
		return err
	}

	// Step 5b: back-fill stock_movements.created for rows that have no timestamp.
	if _, err := db.NewQuery(
		"UPDATE stock_movements SET created = datetime('now') WHERE created IS NULL OR created = ''",
	).Execute(); err != nil {
		return err
	}

	return nil
}
