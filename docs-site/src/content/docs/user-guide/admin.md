---
title: Admin Guide
description: System logs, user management, and maintenance for administrators.
---

The admin section (`/admin`) is restricted to users with the `admin` role.

## System logs

`/admin/logs` — application-level event log. Every significant operation (bill creation, stock adjustment, transfer completion, errors) writes a log record.

| Field | Notes |
|---|---|
| Level | `INFO` · `WARNING` · `ERROR` |
| Message | What happened |
| Data | JSON payload with context (product ID, quantities, etc.) |
| Created | Timestamp |

Logs older than **90 days** are pruned by the nightly maintenance job.

The log table is filterable by level. Use it to:
- Audit who did what and when
- Diagnose errors after the fact
- Track stock adjustments and bill creation

## User management

`/admin/users` — create, edit, and deactivate users. Same interface as the manager view, but admins can also change roles, including granting or revoking `admin` access. Use the key icon on a user row to set a new password.

**Changing a `pos` user's shop:** update their `assigned_shop` field. The change takes effect on their next login (the billing page re-reads the shop from the auth record).

## Backups

`/admin/backups` manages the hosted database:

- **Backup now** creates a labeled NDJSON export in R2.
- **Download** saves a copy locally.
- **Restore** replaces all data in one transaction after typing `RESTORE`.
- A `pre-restore-*` safety backup is written first; writes are blocked while
  restoring, and reads stay available.
- The nightly export runs at 20:00 UTC / 01:30 IST.

Restoring an older backup discards writes made after it. If the current admin
account is not present in the backup, that session is invalidated.

There is no PocketBase `/_/` panel. Direct database/index editing is not exposed
in the app.

## Pre-delete protection

Deletion rules:

- **Products** referenced by stock, movements, bills, returns, or transfers are
  soft-deleted (`is_active = false`) and disappear from active lists. History
  and `created_by` references remain.
- **Locations** referenced by stock, bills, or transfers are blocked.
- **Vendors** with purchase batches are blocked.
- Unreferenced products are hard-deleted.

## Runtime behaviour

- The Worker and its SQLite Durable Object start on demand; normal deploys keep
  the database.
- Schema migrations run only when a new version is deployed and the Durable
  Object restarts.
- The nightly job prunes logs older than 90 days and writes the R2 export.
- Cloudflare Durable Object SQLite PITR covers the previous 30 days for
  same-database recovery.
