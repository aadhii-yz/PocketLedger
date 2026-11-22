import { Hono } from "hono";
import type { Env } from "./env";
import { LedgerDO, type BeginImportInput } from "./ledger-do";

const app = new Hono<{ Bindings: Env }>();

const DO_NAME = "main";

function ledger(env: Env) {
  return env.LEDGER.getByName(DO_NAME);
}

app.get("/api/health", (c) =>
  c.json({ ok: true, service: "pocketledger-worker", storage: "durable-object" }),
);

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

app.get("/api/admin/schema", async (c) => {
  return c.json(await ledger(c.env).schemaInfo());
});

app.get("/api/admin/stats", async (c) => {
  return c.json(await ledger(c.env).targetStats());
});

app.post("/api/admin/import/begin", async (c) => {
  let input: BeginImportInput = {};
  const raw = await c.req.text();
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") input = parsed as BeginImportInput;
    } catch {
      return c.json({ message: "invalid JSON body" }, 400);
    }
  }
  const result = await ledger(c.env).beginImport(input);
  if (result.ok) return c.json(result);
  return c.json(result, result.code === "not_empty" ? 409 : 400);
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

app.post("/api/admin/import/abort", async (c) => {
  return c.json(await ledger(c.env).abortImport());
});

app.get("/api/admin/import/status", async (c) => {
  return c.json({
    tables: await ledger(c.env).tableCounts(),
    migrations: await ledger(c.env).migrationStatus(),
  });
});

app.all("/api/*", (c) => c.json({ message: "not found" }, 404));

// Static assets and the SPA fallback are configured in wrangler.jsonc with
// run_worker_first only for /api/*. This branch keeps `wrangler dev` useful if
// the Worker is invoked for a non-API path anyway.
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

app.onError((err, c) => {
  console.error("worker error", err);
  return c.json({ message: err instanceof Error ? err.message : "internal error" }, 500);
});

export { LedgerDO };
export default app;
