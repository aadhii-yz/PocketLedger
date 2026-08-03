package services

import (
	"fmt"
	"time"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

// NextBatchNumber returns the next auto-generated stock batch number for today:
// PUR-{YYYY-MM-DD}-{NNN}, where NNN is one past the largest numeric suffix used
// today (same MAX+1 pattern as NextBillNumber, but date-scoped).
func NextBatchNumber(app core.App) (string, error) {
	date := time.Now().Format("2006-01-02")
	prefix := "PUR-" + date + "-"
	type maxResult struct {
		Max int `db:"max"`
	}
	var r maxResult
	if err := app.DB().NewQuery(
		"SELECT COALESCE(MAX(CAST(SUBSTR(batch_number, {:start}) AS INTEGER)), 0) AS max FROM stock_batches WHERE batch_number LIKE {:prefix}",
	).Bind(dbx.Params{
		"start":  len(prefix) + 1,
		"prefix": prefix + "%",
	}).One(&r); err != nil {
		return "", err
	}
	return fmt.Sprintf("%s%03d", prefix, r.Max+1), nil
}

// VendorBatchLabel returns a batch label for a vendor purchase on the given
// date: "{Vendor} - {YYYY-MM-DD}", appending "-2", "-3", ... until the label is
// unused (same vendor can deliver twice in one day).
func VendorBatchLabel(app core.App, vendorName string, date time.Time) (string, error) {
	base := fmt.Sprintf("%s - %s", vendorName, date.Format("2006-01-02"))
	for suffix := 1; ; suffix++ {
		candidate := base
		if suffix > 1 {
			candidate = fmt.Sprintf("%s-%d", base, suffix)
		}
		var count int
		if err := app.DB().NewQuery("SELECT COUNT(*) FROM stock_batches WHERE batch_number = {:n}").
			Bind(dbx.Params{"n": candidate}).Row(&count); err != nil {
			return "", err
		}
		if count == 0 {
			return candidate, nil
		}
	}
}
