// WP-0.3: extract every distinct PocketBase/SDK and customFetch call shape
// from frontend/src into docs/pb-usage-inventory.md.
//
// The frontend's TypeScript compiler is reused so call shapes are read from the
// AST instead of regexes. Run from worker/: npm run extract:usage

import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "../..");
const SRC = join(ROOT, "frontend/src");
const OUT = join(ROOT, "docs/pb-usage-inventory.md");

const sources = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(svelte|ts|js)$/.test(entry)) sources.push(full);
  }
}
walk(SRC);
sources.sort();

const collectionCalls = new Map();
const customCalls = new Map();

function propName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node)) return node.text;
  return undefined;
}

function objectProperty(object, name) {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  for (const prop of object.properties) {
    if (ts.isPropertyAssignment(prop) && propName(prop.name) === name) return prop.initializer;
    if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === name) return prop.name;
  }
  return undefined;
}

function literalText(node) {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) text += `<${span.expression.getText()}>${span.literal.text}`;
    return text;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (ts.isNumericLiteral(node)) return node.text;
  return node.getText().replace(/\s+/g, " ").trim();
}

function callShape(call) {
  const expr = call.expression;
  if (ts.isIdentifier(expr) && expr.text === "customFetch") {
    return { kind: "custom", path: literalText(call.arguments[0]), call };
  }
  if (!ts.isPropertyAccessExpression(expr)) return undefined;
  const method = expr.name.text;
  const target = expr.expression;
  if (!ts.isCallExpression(target)) return undefined;
  const inner = target.expression;
  if (ts.isPropertyAccessExpression(inner) && inner.name.text === "collection") {
    const name = literalText(target.arguments[0]);
    if (!name) return undefined;
    return { kind: "collection", collection: name, method, call };
  }
  return undefined;
}

function normalizePath(raw) {
  if (!raw) return "<dynamic>";
  return raw
    .replace(/\$\{[^}]*\}/g, ":param")
    .replace(/<[^>]+>/g, ":param");
}

function visit(node, file, sourceText, baseLine) {
  if (ts.isCallExpression(node)) {
    const shape = callShape(node);
    if (shape?.kind === "collection") {
      const { collection, method, call } = shape;
      const optionsIndex =
        method === "getList" ? 2 : method === "getOne" ? 1 : method === "update" ? 1 : 0;
      const args = call.arguments;
      const options = args[optionsIndex];
      const filter = literalText(objectProperty(options, "filter"));
      const sort = literalText(objectProperty(options, "sort"));
      const expand = literalText(objectProperty(options, "expand"));
      const fields = literalText(objectProperty(options, "fields"));
      const page = method === "getList" ? literalText(args[0]) : undefined;
      const perPage = method === "getList" ? literalText(args[1]) : undefined;
      let payload;
      if (method === "create" || method === "update") {
        const body = method === "create" ? args[0] : args[1];
        if (ts.isObjectLiteralExpression(body)) {
          payload = body.properties
            .map((p) => propName(p.name))
            .filter(Boolean)
            .sort()
            .join(", ");
        } else {
          payload = body ? "<FormData> or dynamic" : undefined;
        }
      }
      const key = JSON.stringify({ collection, method, filter, sort, expand, fields, page, perPage, payload });
      const row = collectionCalls.get(key) ?? {
        collection,
        method,
        filter,
        sort,
        expand,
        fields,
        page,
        perPage,
        payload,
        count: 0,
        sites: [],
      };
      row.count += 1;
      row.sites.push(`${relative(ROOT, file)}:${lineOf(sourceText, call, baseLine)}`);
      collectionCalls.set(key, row);
    } else if (shape?.kind === "custom") {
      const { path, call } = shape;
      const options = call.arguments[1];
      const method = literalText(objectProperty(options, "method")) ?? "GET";
      let body = objectProperty(options, "body");
      if (body && ts.isCallExpression(body) && ts.isPropertyAccessExpression(body.expression)) {
        if (body.expression.name.text === "stringify") body = body.arguments[0];
      }
      const bodyKeys =
        body && ts.isObjectLiteralExpression(body)
          ? body.properties
              .map((p) => propName(p.name))
              .filter(Boolean)
              .sort()
              .join(", ")
          : undefined;
      const normalized = normalizePath(path).replace(/\?.*$/, "<query>");
      const key = JSON.stringify({ method, path: normalized, bodyKeys });
      const row = customCalls.get(key) ?? {
        method,
        path: normalized,
        bodyKeys,
        count: 0,
        sites: [],
      };
      row.count += 1;
      row.sites.push(`${relative(ROOT, file)}:${lineOf(sourceText, call, baseLine)}`);
      customCalls.set(key, row);
    }
  }
  ts.forEachChild(node, (child) => visit(child, file, sourceText, baseLine));
}

function lineOf(sourceText, node, baseLine) {
  return baseLine + sourceText.slice(0, node.getStart()).split("\n").length;
}

for (const file of sources) {
  const raw = readFileSync(file, "utf8");
  const scripts = file.endsWith(".svelte")
    ? [...raw.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => ({
        text: m[1],
        offset: raw.slice(0, m.index + m[0].indexOf(">") + 1).split("\n").length - 1,
      }))
    : [{ text: raw, offset: 0 }];
  for (const script of scripts) {
    const sf = ts.createSourceFile(file, script.text, ts.ScriptTarget.Latest, true);
    visit(sf, file, script.text, script.offset);
  }
}

const collections = [...collectionCalls.values()].sort((a, b) =>
  `${a.collection}.${a.method}`.localeCompare(`${b.collection}.${b.method}`),
);
const customs = [...customCalls.values()].sort((a, b) =>
  `${a.path}.${a.method}`.localeCompare(`${b.path}.${b.method}`),
);

const keySet = (rows, key) =>
  [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort();

function table(headers, rows) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map((cell) => String(cell ?? "").replaceAll("|", "\\|")).join(" | ")} |`),
  ].join("\n");
}

const md = `# PocketBase usage inventory

Generated by \`worker/scripts/extract-pb-usage.mjs\` (\`npm run extract:usage\`).
Scope: every \`pb.collection(...)\` and \`customFetch(...)\` call in \`frontend/src\`.
This file defines the PocketBase-compatible shim's scope (WP-0.3). Anything not
listed here is out of scope.

## Collections and methods

${table(
  ["Collection", "Method", "Calls", "Sites"],
  collections.map((r) => [r.collection, r.method, r.count, r.sites.join("<br>")]),
)}

### Filters

${table(["Collection", "Filter"], keySet(collections, "filter").map((f) => {
  const owners = [...new Set(collections.filter((r) => r.filter === f).map((r) => r.collection))].sort();
  return [owners.join(", "), f];
}))}

### Sorts

${keySet(collections, "sort").map((s) => `- \`${s}\``).join("\n")}

### Expands

${keySet(collections, "expand").map((e) => `- \`${e}\``).join("\n")}

### Sparse fields

${keySet(collections, "fields").map((f) => `- \`${f}\``).join("\n")}

### Paging

${collections
  .filter((r) => r.method === "getList")
  .map((r) => `- \`${r.collection}.getList(${r.page}, ${r.perPage})\` — ${r.sites.join(", ")}`)
  .join("\n")}

### Write payload keys

${table(
  ["Collection", "Method", "Payload keys", "Calls"],
  collections
    .filter((r) => r.payload)
    .map((r) => [r.collection, r.method, r.payload, r.count]),
)}

## Custom routes

${table(
  ["Method", "Path", "Body keys", "Calls", "Sites"],
  customs.map((r) => [r.method, r.path, r.bodyKeys, r.count, r.sites.join("<br>")]),
)}

## Totals

- ${collections.reduce((n, r) => n + r.count, 0)} collection call sites, ${collections.length} distinct shapes.
- ${customs.reduce((n, r) => n + r.count, 0)} customFetch call sites, ${customs.length} distinct shapes.
`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, md);
console.log(`wrote ${OUT}`);
console.log(`${collections.length} collection shapes, ${customs.length} custom shapes`);
