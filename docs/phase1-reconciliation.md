# Phase 1 import reconciliation

> Historical record. The migration is complete; production is
> `https://mygarments.yzlabs.dev`. The target below was the old staging
> hostname.

Source: `temp/testDB/data.db` (the 2026-11-22 fixture, superseded by
`temp/snapshots/finalDB/`)
Target: `https://pocketledger-staging.adithyaselvam1102.workers.dev`

| metric | source | target | status |
| --- | --- | --- | --- |
| locations | 2 | 2 | ok |
| users | 4 | 5 | recreated |
| categories | 22 | 22 | ok |
| products | 266 | 266 | ok |
| vendors | 2 | 2 | ok |
| stock_batches | 2 | 2 | ok |
| stock_movements | 2376 | 2376 | ok |
| stock | 397 | 397 | ok |
| bills | 874 | 874 | ok |
| bill_items | 1724 | 1724 | ok |
| bill_returns | 51 | 51 | ok |
| bill_return_items | 61 | 61 | ok |
| stock_transfers | 15 | 15 | ok |
| stock_transfer_items | 134 | 134 | ok |
| system_logs | 972 | 972 | ok |
| print_settings | 1 | 1 | ok |
| files | 0 | 0 | ok |
| sum(stock.quantity) | 3511 | 3511 | ok |
| sum(bills.grand_total) | 457295.41000000003 | 457295.41000000003 | ok |
| sum(bill_returns.refund_total) | 16433.84 | 16433.84 | ok |
| max(bill_number) | INV-0874 | INV-0874 | ok |
| max(transfer_number) | TRF-0017 | TRF-0017 | ok |
| inactive products | 9 | 9 | ok |

**PASS**

Users are not imported. Test accounts use fresh PBKDF2 hashes (WP-3.7); the final
production accounts were provisioned with the snapshot's original user IDs and
new passwords, so `created_by` references remain valid.
