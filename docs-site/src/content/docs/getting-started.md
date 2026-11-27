---
title: Getting Started
description: Overview of PocketLedger and how to use the hosted app.
---

PocketLedger is a **hosted web app** for billing, inventory and thermal printing.
The backend runs on Cloudflare Workers with one SQLite-backed Durable Object;
the frontend is a SvelteKit PWA. A separate **Flutter companion app** bridges the
browser to your local USB/TCP printers.

There is no VPS, Go binary, PocketBase process or external SQL database to run.

## Architecture at a glance

```
          ┌─────────────────────────────────┐
          │   Cloudflare Worker             │
          │   Hono + LedgerDO (SQLite)      │
          │   https://mygarments.yzlabs.dev │
          └────────────┬────────────────────┘
                       │ HTTPS API
          ┌────────────▼────────────────────┐
          │   SvelteKit PWA                 │
          │   Billing · Inventory · Reports │
          └────────────┬────────────────────┘
                       │ localhost:8765 or JS channel
          ┌────────────▼────────────────────┐
          │   Companion App (Flutter)       │
          │   Linux / Windows / Android     │
          │   USB + TCP/IP printer access   │
          └────────────┬────────────────────┘
                       │ USB / TCP 9100
          ┌────────────▼────────────────────┐
          │   Thermal Printers              │
          │   TVS RP 3230 (receipt, 80 mm)  │
          │   TVS LP 46 (label, 50×30 mm)   │
          └─────────────────────────────────┘
```

## Using the hosted app

1. Open `https://mygarments.yzlabs.dev` in a modern browser.
2. Sign in with the account provided by your administrator.
3. On Android, install the PWA from the browser menu if you want an app icon.
4. Install the companion app on any device that prints (see below).

The app is same-origin: the Worker serves both the SPA and `/api/*`.

## Accounts and roles

An existing admin creates staff accounts in **Admin → Users**. Each account has
one of these roles:

| Role | Access |
|---|---|
| `admin` | Users, system logs, backups, full access |
| `manager` | Reports, stock, billing, locations, users |
| `stock_entry` | Inventory adjustments and transfers |
| `pos` | Billing at their assigned shop only |

For `pos` users, set the **Assigned shop**. The backend enforces that shop for
direct record creation and the UI scopes the billing page to it.

Passwords are reset from **Admin → Users** using the key icon on the user row.

## Install the companion app (printing)

Browsers cannot open USB devices or raw TCP sockets, so printing uses the
companion app:

- [Linux installation](/PocketLedger/installation/linux/)
- [Windows installation](/PocketLedger/installation/windows/)
- [Android installation](/PocketLedger/installation/android/)

Enter the hosted PocketLedger URL in the companion app's **Settings** tab, then
use **Save & Open App**. The same app can run alongside a normal browser and
expose `http://localhost:8765` for browser-based printing.

## Operator notes

The app is operated from the repository, not from this docs site:

- Worker source, migrations, tests and deploy commands: `worker/README.md`
- Branch layout: `master` is the Worker; `old-go-backend` is the archived
  Go/PocketBase implementation
- Production deploy is manual with `wrangler`; there is no GitHub–Cloudflare
  integration
- Backups are managed in the app at **Admin → Backups** and by the nightly R2
  export

If you are running a private instance, see the repository README for local
Worker development and deployment. There is no PocketBase admin panel.
