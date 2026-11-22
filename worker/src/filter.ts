import type { CollectionSpec, FieldSpec } from "./pb-schema";

export class FilterError extends Error {}

export interface SqlFragment {
  sql: string;
  params: SqlStorageValue[];
}

type Op = "=" | "!=" | ">" | ">=" | "<" | "<=" | "~" | "!~";

class Parser {
  private index = 0;

  constructor(
    private readonly input: string,
    private readonly spec: CollectionSpec,
  ) {}

  parse(): SqlFragment {
    const fragment = this.parseOr();
    this.skipSpace();
    if (this.index !== this.input.length) throw new FilterError("trailing filter input");
    return fragment;
  }

  private parseOr(): SqlFragment {
    let left = this.parseAnd();
    for (;;) {
      this.skipSpace();
      if (!this.consume("||")) return left;
      const right = this.parseAnd();
      left = { sql: `(${left.sql} OR ${right.sql})`, params: [...left.params, ...right.params] };
    }
  }

  private parseAnd(): SqlFragment {
    let left = this.parsePrimary();
    for (;;) {
      this.skipSpace();
      if (!this.consume("&&")) return left;
      const right = this.parsePrimary();
      left = { sql: `(${left.sql} AND ${right.sql})`, params: [...left.params, ...right.params] };
    }
  }

  private parsePrimary(): SqlFragment {
    this.skipSpace();
    if (this.consume("(")) {
      const inner = this.parseOr();
      this.skipSpace();
      if (!this.consume(")")) throw new FilterError("missing closing parenthesis");
      return inner;
    }
    return this.parseTerm();
  }

  private parseTerm(): SqlFragment {
    const field = this.readIdentifier();
    const spec =
      this.spec.fields[field] ??
      (field === "id" || (field === "created" && this.spec.created) || (field === "updated" && this.spec.updated)
        ? { kind: "text" as const }
        : undefined);
    if (!spec) throw new FilterError(`unknown filter field: ${field}`);
    this.skipSpace();
    const op = this.readOperator();
    this.skipSpace();
    const value = this.readValue();
    return toFragment(field, spec, op, value);
  }

  private readIdentifier(): string {
    this.skipSpace();
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.input.slice(this.index));
    if (!match) throw new FilterError("expected a field name");
    this.index += match[0].length;
    return match[0];
  }

  private readOperator(): Op {
    for (const op of ["!=", ">=", "<=", "~", "!~", "=", ">", "<"] as const) {
      if (this.consume(op)) return op;
    }
    throw new FilterError("unknown filter operator");
  }

  private readValue(): string {
    this.skipSpace();
    const quote = this.input[this.index];
    if (quote === '"' || quote === "'") {
      this.index += 1;
      let value = "";
      for (;;) {
        if (this.index >= this.input.length) throw new FilterError("unterminated string");
        const ch = this.input[this.index];
        if (ch === "\\") {
          this.index += 1;
          if (this.index >= this.input.length) throw new FilterError("unterminated escape");
          value += this.input[this.index];
          this.index += 1;
          continue;
        }
        if (ch === quote) {
          this.index += 1;
          return value;
        }
        value += ch;
        this.index += 1;
      }
    }
    const start = this.index;
    while (this.index < this.input.length) {
      const ch = this.input[this.index];
      if (/\s|\)|&|\|/.test(ch)) break;
      this.index += 1;
    }
    if (this.index === start) throw new FilterError("missing filter value");
    return this.input.slice(start, this.index);
  }

  private consume(token: string): boolean {
    if (!this.input.startsWith(token, this.index)) return false;
    this.index += token.length;
    return true;
  }

  private skipSpace(): void {
    while (this.index < this.input.length && /\s/.test(this.input[this.index])) this.index += 1;
  }
}

function toFragment(field: string, spec: FieldSpec, op: Op, raw: string): SqlFragment {
  const column = `"${field}"`;
  let value: SqlStorageValue = raw;
  if (spec.kind === "bool") {
    if (raw === "true" || raw === "1") value = 1;
    else if (raw === "false" || raw === "0") value = 0;
    else throw new FilterError(`invalid boolean for ${field}`);
  } else if (spec.kind === "number") {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw new FilterError(`invalid number for ${field}`);
    value = parsed;
  }

  if (op === "~" || op === "!~") {
    if (spec.kind === "json") throw new FilterError("cannot search a JSON field");
    const needle = `%${raw.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    const sql = `LOWER(CAST(${column} AS TEXT)) ${op === "~" ? "LIKE" : "NOT LIKE"} LOWER(?) ESCAPE '\\'`;
    return { sql, params: [needle] };
  }
  return { sql: `${column} ${op} ?`, params: [value] };
}

/** Parse a PocketBase filter string into bound SQL, rejecting unknown fields/operators. */
export function parseFilter(filter: string, spec: CollectionSpec): SqlFragment {
  if (!filter.trim()) return { sql: "1", params: [] };
  return new Parser(filter, spec).parse();
}

/** Build an ORDER BY clause from a PocketBase `sort` value. */
export function parseSort(sort: string, spec: CollectionSpec): string {
  if (!sort.trim()) return "";
  const allowed = new Set([...Object.keys(spec.fields), "id", "created", "updated"]);
  const parts: string[] = [];
  for (const rawPart of sort.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const desc = part.startsWith("-");
    const field = desc ? part.slice(1) : part;
    if (!allowed.has(field)) throw new FilterError(`unknown sort field: ${field}`);
    if (field === "created" && !spec.created) throw new FilterError(`unknown sort field: ${field}`);
    if (field === "updated" && !spec.updated) throw new FilterError(`unknown sort field: ${field}`);
    parts.push(`"${field}" ${desc ? "DESC" : "ASC"}`);
  }
  return parts.length > 0 ? ` ORDER BY ${parts.join(", ")}` : "";
}
