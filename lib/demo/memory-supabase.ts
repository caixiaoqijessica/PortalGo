/**
 * In-memory stand-in for the slice of the Supabase (PostgREST) client that PortalGo uses, so demo
 * mode can run the admin console with no database.
 *
 * It is a small query engine, not a mock: it really filters, sorts, limits, counts, inserts,
 * upserts, updates and deletes, and it reproduces the one piece of logic the app leaves to the
 * database (the generated `rice_score` column). It does NOT enforce CHECK constraints or row-level
 * security: the app validates input before writing, and demo mode has no untrusted writers.
 *
 * Supported: from(t).select(cols, {count, head}) / insert / upsert / update / delete, filters
 * eq, neq, gt, gte, lt, lte, in, is, then order, limit, single, maybeSingle. Awaiting the builder
 * runs it and returns { data, error, count } like supabase-js does.
 */
import { randomUUID } from "node:crypto";

export type Row = Record<string, unknown>;
export type SupabaseError = { message: string; code?: string };
export type SupabaseResult = {
  data: Row | Row[] | null;
  error: SupabaseError | null;
  count: number | null;
};

const PRIMARY_KEY: Record<string, string> = {
  generation_runs: "id",
  feedback_events: "id",
  backlog_items: "id",
  api_cost_rates: "metric",
  itineraries: "id",
};

/** `round(reach * impact * confidence / effort, 2)`, the generated column on backlog_items. */
export function riceScore(row: Row): number | null {
  const reach = Number(row.reach);
  const impact = Number(row.impact);
  const confidence = Number(row.confidence);
  const effort = Number(row.effort);
  if (![reach, impact, confidence, effort].every(Number.isFinite) || effort === 0) return null;
  return Math.round(((reach * impact * confidence) / effort) * 100) / 100;
}

function withDefaults(table: string, input: Row, now: string): Row {
  const row: Row = { ...input };
  switch (table) {
    case "feedback_events":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.status ??= "new";
      row.reasons ??= [];
      row.theme ??= null;
      row.backlog_id ??= null;
      break;
    case "backlog_items":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.updated_at ??= now;
      row.status ??= "idea";
      break;
    case "api_cost_rates":
      row.usd_per_call ??= 0;
      break;
    case "itineraries":
      row.created_at ??= now;
      break;
    default:
      break;
  }
  return withGenerated(table, row);
}

function withGenerated(table: string, row: Row): Row {
  if (table === "backlog_items") row.rice_score = riceScore(row);
  return row;
}

/** Ordering that matches Postgres for the types the app stores: numbers numerically, text/ISO times lexically. */
function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1; // nulls last, like Postgres ascending
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function project(row: Row, columns: string | null): Row {
  if (!columns || columns.trim() === "*") return structuredClone(row);
  const out: Row = {};
  for (const col of columns.split(",").map((c) => c.trim()).filter(Boolean)) {
    out[col] = structuredClone(row[col]);
  }
  return out;
}

class QueryBuilder implements PromiseLike<SupabaseResult> {
  private op: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private payload: Row | Row[] | null = null;
  private columns: string | null = null;
  private wantCount = false;
  private headOnly = false;
  private filters: Array<(row: Row) => boolean> = [];
  private ordering: { column: string; ascending: boolean } | null = null;
  private max: number | null = null;
  private singleMode: "one" | "maybe" | null = null;

  constructor(
    private readonly db: MemorySupabase,
    private readonly table: string
  ) {}

  select(columns = "*", options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }) {
    this.columns = columns;
    if (options?.count) this.wantCount = true;
    if (options?.head) this.headOnly = true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = rows;
    return this;
  }
  upsert(rows: Row | Row[]) {
    this.op = "upsert";
    this.payload = rows;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }

  private where(test: (row: Row) => boolean) {
    this.filters.push(test);
    return this;
  }
  eq(column: string, value: unknown) {
    return this.where((r) => r[column] === value);
  }
  neq(column: string, value: unknown) {
    return this.where((r) => r[column] !== value);
  }
  gt(column: string, value: unknown) {
    return this.where((r) => r[column] != null && compare(r[column], value) > 0);
  }
  gte(column: string, value: unknown) {
    return this.where((r) => r[column] != null && compare(r[column], value) >= 0);
  }
  lt(column: string, value: unknown) {
    return this.where((r) => r[column] != null && compare(r[column], value) < 0);
  }
  lte(column: string, value: unknown) {
    return this.where((r) => r[column] != null && compare(r[column], value) <= 0);
  }
  in(column: string, values: unknown[]) {
    return this.where((r) => values.includes(r[column]));
  }
  is(column: string, value: null | boolean) {
    return this.where((r) => (value === null ? r[column] == null : r[column] === value));
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.ordering = { column, ascending: options?.ascending ?? true };
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  maybeSingle() {
    this.singleMode = "maybe";
    return this;
  }
  /** Exactly one row, or an error (like PostgREST's PGRST116). */
  single() {
    this.singleMode = "one";
    return this;
  }

  then<R1 = SupabaseResult, R2 = never>(
    onfulfilled?: ((value: SupabaseResult) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected);
  }

  private fail(message: string, code?: string): SupabaseResult {
    return { data: null, error: { message, code }, count: null };
  }

  private run(): SupabaseResult {
    const rows = this.db.rows(this.table);
    if (!rows) return this.fail(`relation "public.${this.table}" does not exist`, "42P01");

    const now = new Date().toISOString();
    const pk = PRIMARY_KEY[this.table] ?? "id";
    const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));

    if (this.op === "insert" || this.op === "upsert") {
      const inputs = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
      const written: Row[] = [];
      for (const input of inputs) {
        const row = withDefaults(this.table, input, now);
        const index = rows.findIndex((r) => r[pk] === row[pk]);
        if (index >= 0) {
          if (this.op === "insert") {
            return this.fail(`duplicate key value violates unique constraint "${this.table}_pkey"`, "23505");
          }
          rows[index] = withGenerated(this.table, { ...rows[index], ...row });
          written.push(rows[index]);
        } else {
          rows.push(row);
          written.push(row);
        }
      }
      return this.shape(written);
    }

    if (this.op === "update") {
      const targets = matches();
      for (const row of targets) {
        Object.assign(row, this.payload ?? {});
        withGenerated(this.table, row);
      }
      return this.shape(targets);
    }

    if (this.op === "delete") {
      const targets = new Set(matches());
      const kept = rows.filter((r) => !targets.has(r));
      rows.length = 0;
      rows.push(...kept);
      return this.shape([...targets]);
    }

    return this.shape(matches());
  }

  /** Apply ordering, limit, projection, counting and single-row rules to a result set. */
  private shape(matched: Row[]): SupabaseResult {
    const count = this.wantCount ? matched.length : null;
    let rows = [...matched];

    if (this.ordering) {
      const { column, ascending } = this.ordering;
      rows.sort((a, b) => (ascending ? 1 : -1) * compare(a[column], b[column]));
    }
    if (this.max !== null) rows = rows.slice(0, this.max);
    if (this.headOnly) return { data: null, error: null, count };

    const projected = rows.map((r) => project(r, this.columns));
    if (this.singleMode) {
      if (projected.length === 1) return { data: projected[0], error: null, count };
      if (projected.length === 0 && this.singleMode === "maybe") return { data: null, error: null, count };
      return this.fail("JSON object requested, multiple (or no) rows returned", "PGRST116");
    }
    return { data: projected, error: null, count };
  }
}

export class MemorySupabase {
  private readonly store = new Map<string, Row[]>();

  constructor() {
    for (const table of Object.keys(PRIMARY_KEY)) this.store.set(table, []);
  }

  from(table: string): QueryBuilder {
    return new QueryBuilder(this, table);
  }

  /** @internal The live rows of a table, or undefined when the table doesn't exist. */
  rows(table: string): Row[] | undefined {
    return this.store.get(table);
  }

  /** Bulk-load rows (seeding), applying the same defaults and generated columns as an insert. */
  load(table: string, rows: Row[]): void {
    const target = this.store.get(table);
    if (!target) throw new Error(`unknown table ${table}`);
    const now = new Date().toISOString();
    for (const row of rows) target.push(withDefaults(table, row, now));
  }

  /** Forget everything (demo "reset"). */
  clear(): void {
    for (const rows of this.store.values()) rows.length = 0;
  }
}
