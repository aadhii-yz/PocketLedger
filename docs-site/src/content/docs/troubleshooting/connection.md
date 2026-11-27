---
title: Connection Issues
description: Fix network, HTTPS, and API connection problems.
---

## App unreachable

Test the hosted Worker directly:

```bash
curl https://mygarments.yzlabs.dev/api/health
# Expected: {"ok":true,"service":"pocketledger-worker","storage":"durable-object"}
```

If this fails:

- Check the device's internet connection and DNS.
- Confirm the URL uses **https://**.
- Check Cloudflare status if multiple devices are affected.
- The Worker and Durable Object have no VPS process, port 8090 or reverse proxy
  to inspect.

The SPA is served by the same Worker. A browser refresh should return the app;
unknown `/api/*` paths return JSON `404`, not the SPA.

## PWA shows the offline banner

The banner appears when `navigator.onLine` is false or an API request fails.
Common causes:

- no network on the device
- Cloudflare/Worker outage
- the device is on a captive portal or VPN that blocks the domain
- an old cached build; close and reopen the PWA

Reference data (`products`, `categories`, `locations`) may be served from the
5-minute PWA cache. Stock and `/api/custom/*` are **NetworkOnly**; billing
cannot work offline.

## Camera barcode scanning not working

Camera access requires a **secure context** (HTTPS or `localhost`). Use the
hosted HTTPS URL; plain `http://` on a LAN IP is blocked by Chrome/Safari.

On iOS, the app falls back to `@zxing/browser`; the native `BarcodeDetector` is
Android-only.

## Companion app can't reach localhost:8765

If using the browser PWA alongside the companion app and prints aren't going
through:

1. Make sure the companion app is running, not merely installed.
2. On Android, start/enable the background service; check the persistent
   notification.
3. Test `curl http://localhost:8765/status`.
4. Confirm the app is using the same device; loopback does not cross devices.

## Login fails

- Confirm the account exists in **Admin → Users**.
- Confirm the role is set; blank roles do not get a useful dashboard.
- Ask an admin to reset the password from the key icon.
- `401` responses after expiry are expected: log in again. Worker tokens last
  five days.

## Old PocketBase links no longer work

The PocketBase admin panel (`/_/`), superuser commands, and VPS ports are gone.
Use the in-app **Admin** pages for users, logs and backups.
