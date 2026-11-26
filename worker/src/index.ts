import { Hono, type Context, type MiddlewareHandler } from "hono";
import { signToken, verifyPassword, verifyToken } from "./auth";
import { assertBackupKey, backupPrefix, listBackups, parseBackup } from "./backup";
import type { Env } from "./env";
import {
  LedgerDO,
  PUBLIC_TABLES,
  type BeginImportInput,
  type RpcResult,
  type SeedAccount,
} from "./ledger-do";
import type { CurrentUser } from "./domain/util";
import type { RecordInput, RecordQuery, StoredFile } from "./records";

type AppEnv = { Bindings: Env; Variables: { user: CurrentUser } };

const app = new Hono<AppEnv>();
const DO_NAME = "main";

function ledger(env: Env) {
  return env.LEDGER.getByName(DO_NAME);
}

const ADMIN_USER: CurrentUser = {
  id: "",
  role: "admin",
  assigned_shop: "",
  email: "",
  name: "",
};

async function jsonBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await c.req.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function response(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function exportLabel(kind: "manual" | "pre-restore"): string {
  return `${kind}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`;
}

app.get("/api/health", (c) =>
  c.json({ ok: true, service: "pocketledger-worker", storage: "durable-object" }),
);

// ---------------------------------------------------------------------------
// Admin/import surface
// ---------------------------------------------------------------------------

app.use("/api/admin/*", async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "");
  if (!c.env.IMPORT_TOKEN || token !== c.env.IMPORT_TOKEN) {
    return c.json({ message: "unauthorized" }, 401);
  }
  await next();
});

app.get("/api/admin/health", async (c) => {
  const status = await ledger(c.env).migrationStatus();
  return c.json({ ok: true, durable_object: DO_NAME, ...status });
});

app.get("/api/admin/schema", async (c) => c.json(await ledger(c.env).schemaInfo()));
app.get("/api/admin/stats", async (c) => c.json(await ledger(c.env).targetStats()));
app.get("/api/admin/stock", async (c) =>
  c.json(
    await ledger(c.env).adminStock(
      c.req.query("product") ?? "",
      c.req.query("location") ?? "",
    ),
  ),
);

app.get("/api/admin/transfers/:id/items", async (c) =>
  c.json(await ledger(c.env).adminTransferItems(c.req.param("id"))),
);

app.get("/api/admin/products", async (c) => c.json(await ledger(c.env).adminProducts()));

app.post("/api/admin/products", async (c) => {
  const body = await jsonBody(c);
  if (!body || typeof body.name !== "string" || typeof body.sku !== "string") {
    return c.json({ message: "name and sku are required" }, 400);
  }
  return c.json(await ledger(c.env).adminCreateProduct(body.name, body.sku), 201);
});

app.get("/api/admin/bills/:id", async (c) => c.json(await ledger(c.env).adminBill(c.req.param("id"))));

app.delete("/api/admin/transfer-items/:id", async (c) =>
  c.json(await ledger(c.env).adminDeleteTransferItem(c.req.param("id"))),
);

app.get("/api/admin/locations", async (c) => {
  const result = (await ledger(c.env).custom("locations.list", {}, ADMIN_USER)) as RpcResult;
  if (!result.ok) return response({ message: result.message }, result.status);
  return c.json(result.data);
});

app.post("/api/admin/import/begin", async (c) => {
  const raw = await c.req.text();
  let input: BeginImportInput = {};
  if (raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") input = parsed as BeginImportInput;
    } catch {
      return c.json({ message: "invalid JSON body" }, 400);
    }
  }
  const result = await ledger(c.env).beginImport(input);
  if (result.ok) return c.json(result);
  return c.json(result, result.code === "not_empty" || result.code === "conflict" ? 409 : 400);
});

app.post("/api/admin/import/chunk", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ message: "invalid JSON body" }, 400);
  }
  if (!body || typeof body !== "object") return c.json({ message: "invalid body" }, 400);
  const { table, rows } = body as { table?: unknown; rows?: unknown };
  if (typeof table !== "string" || !Array.isArray(rows)) {
    return c.json({ message: "table and rows are required" }, 400);
  }
  const result = await ledger(c.env).stageImportChunk(table, rows);
  if (!result.ok) return c.json(result, result.code === "no_import" ? 409 : 400);
  return c.json(result);
});

app.post("/api/admin/import/commit", async (c) => {
  const result = await ledger(c.env).importSnapshot();
  if (result.ok) return c.json(result);
  const status = result.code === "no_import" || result.code === "not_empty" ? 409 : 422;
  return c.json(result, status);
});

app.post("/api/admin/import/abort", async (c) => c.json(await ledger(c.env).abortImport()));

app.get("/api/admin/import/status", async (c) =>
  c.json({
    tables: await ledger(c.env).tableCounts(),
    migrations: await ledger(c.env).migrationStatus(),
  }),
);

app.post("/api/admin/maintenance", async (c) => {
  const result = await ledger(c.env).runMaintenance();
  return c.json(result);
});

app.post("/api/admin/export", async (c) => {
  const result = await ledger(c.env).runMaintenance(false, exportLabel("manual"));
  return c.json(result);
});

app.post("/api/admin/seed-users", async (c) => {
  const body = await jsonBody(c);
  if (!body || !Array.isArray(body.accounts)) {
    return c.json({ message: "accounts array is required" }, 400);
  }
  const accounts: SeedAccount[] = [];
  for (const raw of body.accounts) {
    const account = (raw ?? {}) as Record<string, unknown>;
    const email = typeof account.email === "string" ? account.email : "";
    const password = typeof account.password === "string" ? account.password : "";
    const name = typeof account.name === "string" ? account.name : "";
    const role = typeof account.role === "string" ? account.role : "";
    const assignedShop = typeof account.assigned_shop === "string" ? account.assigned_shop : "";
    const id = typeof account.id === "string" ? account.id.trim() : "";
    if (!email || !password || !name || !["admin", "manager", "pos", "stock_entry"].includes(role)) {
      return c.json({ message: "each account needs email, password, name and a valid role" }, 400);
    }
    if (id && !/^[a-z0-9]{15}$/.test(id)) {
      return c.json({ message: `invalid user id: ${id}` }, 400);
    }
    accounts.push({ id: id || undefined, email, password, name, role, assigned_shop: assignedShop });
  }
  return c.json(await ledger(c.env).seedUsers(accounts));
});

// ---------------------------------------------------------------------------
// Auth (WP-3.1 brought forward so the custom-route gate can authenticate)
// ---------------------------------------------------------------------------

app.post("/api/collections/users/auth-with-password", async (c) => {
  const body = await jsonBody(c);
  const identity = body && typeof body.identity === "string" ? body.identity : "";
  const password = body && typeof body.password === "string" ? body.password : "";
  if (!identity || !password) {
    return c.json({ status: 400, message: "Failed to authenticate.", data: {} }, 400);
  }
  const user = await ledger(c.env).findUserByEmail(identity);
  if (!user || !(await verifyPassword(password, user.password))) {
    return c.json({ status: 400, message: "Failed to authenticate.", data: {} }, 400);
  }
  if (!c.env.JWT_SECRET) return c.json({ message: "JWT_SECRET is not configured" }, 500);
  const token = await signToken(user.id, c.env.JWT_SECRET);
  return c.json({
    token,
    record: {
      id: user.id,
      collectionId: "_pb_users_auth_",
      collectionName: "users",
      email: user.email,
      emailVisibility: false,
      avatar: "",
      name: user.name,
      role: user.role,
      assigned_shop: user.assigned_shop,
      verified: user.verified === 1,
      lastResetSent: "",
      created: user.created,
      updated: user.updated,
    },
  });
});

const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "");
  if (!token || !c.env.JWT_SECRET) {
    return c.json(
      { status: 401, message: "The request requires valid record authorization token.", data: {} },
      401,
    );
  }
  const payload = await verifyToken(token, c.env.JWT_SECRET);
  if (!payload) {
    return c.json(
      { status: 401, message: "The request requires valid record authorization token.", data: {} },
      401,
    );
  }
  const user = await ledger(c.env).getUser(payload.id);
  if (!user) {
    return c.json(
      { status: 401, message: "The request requires valid record authorization token.", data: {} },
      401,
    );
  }
  c.set("user", user);
  await next();
};

function requireRole(...roles: string[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!roles.includes(c.get("user").role)) {
      return c.json({ message: "insufficient role" }, 403);
    }
    await next();
  };
}

async function customRoute(
  c: Context<AppEnv>,
  operation: string,
  payload: Record<string, unknown>,
  successStatus = 200,
): Promise<Response> {
  // RPC stubs are typed with a Disposable intersection; narrow on the plain union.
  const result = (await ledger(c.env).custom(operation, payload, c.get("user"))) as RpcResult;
  if (!result.ok) return response({ message: result.message }, result.status);
  return response(result.data, successStatus);
}

app.use("/api/custom/*", requireAuth);

app.get("/api/custom/backups", requireRole("admin"), async (c) => {
  try {
    return c.json({ prefix: backupPrefix(c.env), backups: await listBackups(c.env) });
  } catch (err) {
    return c.json({ message: err instanceof Error ? err.message : "failed to list backups" }, 503);
  }
});

app.post("/api/custom/backups", requireRole("admin"), async (c) => {
  if (!c.env.BACKUPS) return c.json({ message: "backup bucket is not configured" }, 503);
  const result = await ledger(c.env).runMaintenance(false, exportLabel("manual"));
  if (!result.export_key) return c.json({ message: "backup was not written" }, 500);
  return c.json(result);
});

app.get("/api/custom/backups/download", requireRole("admin"), async (c) => {
  const key = c.req.query("key") ?? "";
  try {
    assertBackupKey(c.env, key);
    if (!c.env.BACKUPS) return c.json({ message: "backup bucket is not configured" }, 503);
    const object = await c.env.BACKUPS.get(key);
    if (!object) return c.json({ message: "backup not found" }, 404);
    const filename = key.slice(backupPrefix(c.env).length).replaceAll(/[^A-Za-z0-9._-]/g, "_");
    return new Response(object.body, {
      headers: {
        "content-type": "application/x-ndjson",
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return c.json({ message: err instanceof Error ? err.message : "invalid backup" }, 400);
  }
});

app.post("/api/custom/backups/restore", requireRole("admin"), async (c) => {
  const body = await jsonBody(c);
  if (!body || typeof body.key !== "string" || body.confirm !== "RESTORE") {
    return c.json({ message: 'key and confirm: "RESTORE" are required' }, 400);
  }
  if (!c.env.BACKUPS) return c.json({ message: "backup bucket is not configured" }, 503);

  try {
    const key = assertBackupKey(c.env, body.key);
    const object = await c.env.BACKUPS.get(key);
    if (!object) return c.json({ message: "backup not found" }, 404);
    if (object.size > 25_000_000) return c.json({ message: "backup is too large to restore" }, 413);

    const parsed = parseBackup(await object.text());
    if ((parsed.rowsByTable.get("users")?.length ?? 0) === 0) {
      throw new Error("backup has no users; refusing to restore without a login");
    }

    const safety = await ledger(c.env).runMaintenance(false, exportLabel("pre-restore"));
    const started = await ledger(c.env).beginImport({
      source: `r2:${key}`,
      include_users: true,
      replace: true,
    });
    if (!started.ok) return c.json(started, 409);

    try {
      for (const table of PUBLIC_TABLES) {
        const rows = parsed.rowsByTable.get(table) ?? [];
        for (let i = 0; i < rows.length; i += 500) {
          const staged = await ledger(c.env).stageImportChunk(table, rows.slice(i, i + 500));
          if (!staged.ok) throw new Error(staged.error ?? `failed to stage ${table}`);
        }
      }
      const committed = await ledger(c.env).importSnapshot();
      if (!committed.ok) {
        await ledger(c.env).abortImport();
        return c.json(committed, 422);
      }
      return c.json({
        ok: true,
        restored: committed.inserted,
        safety_export_key: safety.export_key,
      });
    } catch (err) {
      await ledger(c.env).abortImport();
      throw err;
    }
  } catch (err) {
    return c.json({ message: err instanceof Error ? err.message : "restore failed" }, 422);
  }
});

app.get("/api/custom/barcode/:productId", async (c) => {
  const result = (await ledger(c.env).custom(
    "barcode.get",
    { id: c.req.param("productId") },
    c.get("user"),
  )) as RpcResult;
  if (!result.ok) return response({ message: result.message }, result.status);
  const data = result.data as { png: ArrayBuffer };
  return new Response(data.png, { headers: { "content-type": "image/png" } });
});

app.post("/api/custom/barcode/generate", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "barcode.generate", body);
});

app.post("/api/custom/bills/create", requireRole("admin", "manager", "pos"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "bills.create", body, 201);
});

app.post("/api/custom/bills/delete/:id", requireRole("admin", "manager"), async (c) =>
  customRoute(c, "bills.delete", { id: c.req.param("id") }),
);

app.post("/api/custom/bills/return", requireRole("admin", "manager", "pos"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "bills.return", body, 201);
});

app.get("/api/custom/locations", requireRole("admin", "manager", "pos", "stock_entry"), async (c) =>
  customRoute(c, "locations.list", { type: c.req.query("type") ?? "" }),
);

app.post("/api/custom/locations", requireRole("admin", "manager"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "locations.create", body, 201);
});

app.patch("/api/custom/locations/:id", requireRole("admin", "manager"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "locations.update", { ...body, id: c.req.param("id") });
});

app.post("/api/custom/stock/adjust", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "stock.adjust", body);
});

app.get("/api/custom/stock/alerts", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "stock.alerts", { location_id: c.req.query("location_id") ?? "" }),
);

app.post("/api/custom/stock/threshold", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "stock.threshold", body);
});

app.get("/api/custom/stock/movements", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "stock.movements", { product_id: c.req.query("product_id") ?? "" }),
);

app.post("/api/custom/stock/batches/create", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "batches.create", body, 201);
});

app.get("/api/custom/stock/batches", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "batches.list", {
    vendor_id: c.req.query("vendor_id") ?? "",
    location_id: c.req.query("location_id") ?? "",
  }),
);

app.get("/api/custom/stock/batches/next-number", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "batches.next", {}),
);

app.get("/api/custom/stock/batches/:id", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "batches.detail", { id: c.req.param("id") }),
);

app.get("/api/custom/vendors", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "vendors.list", {}),
);

app.post("/api/custom/vendors", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "vendors.create", body, 201);
});

app.patch("/api/custom/vendors/:id", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "vendors.update", { ...body, id: c.req.param("id") });
});

app.delete("/api/custom/vendors/:id", requireRole("admin"), async (c) =>
  customRoute(c, "vendors.delete", { id: c.req.param("id") }),
);

app.get("/api/custom/transfers", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "transfers.list", {
    status: c.req.query("status") ?? "",
    from_location: c.req.query("from_location") ?? "",
    to_location: c.req.query("to_location") ?? "",
  }),
);

app.get("/api/custom/transfers/:id", requireRole("admin", "manager", "stock_entry"), async (c) =>
  customRoute(c, "transfers.get", { id: c.req.param("id") }),
);

app.post("/api/custom/transfers/create", requireRole("admin", "manager", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "transfers.create", body, 201);
});

for (const [action, operation] of [
  ["complete", "transfers.complete"],
  ["cancel", "transfers.cancel"],
  ["delete", "transfers.delete"],
] as const) {
  app.post(`/api/custom/transfers/:id/${action}`, requireRole("admin", "manager", "stock_entry"), async (c) =>
    customRoute(c, operation, { id: c.req.param("id") }),
  );
}

app.get("/api/custom/stats/dashboard", requireRole("admin", "manager", "pos", "stock_entry"), async (c) =>
  customRoute(c, "stats.dashboard", { shop_id: c.req.query("shop_id") ?? "" }),
);

app.get("/api/custom/users", requireRole("admin", "manager"), async (c) =>
  customRoute(c, "users.list", {}),
);

app.post("/api/custom/logs", requireRole("admin", "manager", "pos", "stock_entry"), async (c) => {
  const body = await jsonBody(c);
  if (!body) return response({ message: "invalid request body" }, 400);
  return customRoute(c, "logs.create", body, 201);
});

app.get("/api/custom/logs", requireRole("admin"), async (c) => customRoute(c, "logs.list", {}));

// ---------------------------------------------------------------------------
// PocketBase-compatible collection records + files (WP-3.2 / WP-3.6)
// ---------------------------------------------------------------------------

async function optionalUser(c: Context<AppEnv>): Promise<CurrentUser | null> {
  const token = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || !c.env.JWT_SECRET) return null;
  const payload = await verifyToken(token, c.env.JWT_SECRET);
  if (!payload) return null;
  return ledger(c.env).getUser(payload.id);
}

function pbResult(result: RpcResult, successStatus = 200): Response {
  if (!result.ok) {
    return response(result.body ?? { status: result.status, message: result.message, data: {} }, result.status);
  }
  return response(result.data, successStatus);
}

function recordQuery(c: Context<AppEnv>): RecordQuery {
  return {
    filter: c.req.query("filter") ?? "",
    sort: c.req.query("sort") ?? "",
    expand: c.req.query("expand") ?? "",
    fields: c.req.query("fields") ?? "",
    page: Number(c.req.query("page") ?? 1) || 1,
    perPage: Number(c.req.query("perPage") ?? 30) || 30,
  };
}

async function recordInput(c: Context<AppEnv>): Promise<RecordInput | null> {
  const contentType = (c.req.header("content-type") ?? "").toLowerCase();
  if (contentType.startsWith("multipart/form-data")) {
    const form = await c.req.parseBody();
    const body: Record<string, unknown> = {};
    let file: StoredFile | undefined;
    for (const [key, value] of Object.entries(form)) {
      if (typeof value === "string") {
        body[key] = value;
      } else if (value instanceof File && key === "logo") {
        file = {
          filename: value.name,
          contentType: value.type || "application/octet-stream",
          bytes: await value.arrayBuffer(),
        };
      }
    }
    return { body, file };
  }
  const body = await jsonBody(c);
  return body ? { body } : null;
}

app.get("/api/files/:collectionId/:recordId/:filename", async (c) => {
  const file = await ledger(c.env).getFile(
    c.req.param("collectionId"),
    c.req.param("recordId"),
    c.req.param("filename"),
  );
  if (!file) {
    return c.json({ status: 404, message: "The requested resource wasn't found.", data: {} }, 404);
  }
  return new Response(file.bytes, { headers: { "content-type": file.contentType } });
});

app.get("/api/collections/:collection/records", async (c) => {
  const user = await optionalUser(c);
  const result = (await ledger(c.env).listRecords(
    c.req.param("collection"),
    recordQuery(c),
    user,
  )) as RpcResult;
  return pbResult(result);
});

app.post("/api/collections/:collection/records", async (c) => {
  const input = await recordInput(c);
  if (!input) return response({ status: 400, message: "Failed to create record.", data: {} }, 400);
  const user = await optionalUser(c);
  const result = (await ledger(c.env).createRecord(
    c.req.param("collection"),
    input,
    user,
  )) as RpcResult;
  return pbResult(result);
});

app.get("/api/collections/:collection/records/:id", async (c) => {
  const user = await optionalUser(c);
  const result = (await ledger(c.env).getRecord(
    c.req.param("collection"),
    c.req.param("id"),
    { expand: c.req.query("expand") ?? "", fields: c.req.query("fields") ?? "" },
    user,
  )) as RpcResult;
  return pbResult(result);
});

app.patch("/api/collections/:collection/records/:id", async (c) => {
  const input = await recordInput(c);
  if (!input) return response({ status: 400, message: "Failed to update record.", data: {} }, 400);
  const user = await optionalUser(c);
  const result = (await ledger(c.env).updateRecord(
    c.req.param("collection"),
    c.req.param("id"),
    input,
    user,
  )) as RpcResult;
  return pbResult(result);
});

app.delete("/api/collections/:collection/records/:id", async (c) => {
  const user = await optionalUser(c);
  const result = (await ledger(c.env).deleteRecord(
    c.req.param("collection"),
    c.req.param("id"),
    user,
  )) as RpcResult;
  if (!result.ok) return pbResult(result);
  return new Response(null, { status: 204 });
});

app.all("/api/*", (c) => c.json({ message: "not found" }, 404));

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((err, c) => {
  console.error("worker error", err);
  return c.json({ message: err instanceof Error ? err.message : "internal error" }, 500);
});

export { LedgerDO };

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
  scheduled: async (_controller: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(ledger(env).runMaintenance());
  },
};
