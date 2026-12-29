/**
 * In-memory stand-in for the slice of the Supabase (PostgREST) client that PortalGo uses, so demo
 * mode can run the admin console with no database.
 *
 * It is a small query engine, not a mock: it really filters, sorts, limits, counts, inserts,
 * upserts, updates and deletes, and it reproduces the logic the app leaves to the database: the
 * generated `rice_score` column, primary keys and unique constraints (23505), foreign keys (23503)
 * and `on delete cascade`. It does NOT enforce CHECK constraints or row-level security: the app
 * validates input before writing, and demo mode has no untrusted writers.
 *
 * Supported: from(t).select(cols, {count, head}) / insert / upsert(rows, {onConflict,
 * ignoreDuplicates}) / update / delete, filters eq, neq, gt, gte, lt, lte, in, is, then order,
 * limit, range, single, maybeSingle. Awaiting the builder runs it and returns { data, error, count } like
 * supabase-js does. Each call is applied whole or not at all, like one PostgREST request.
 */
import { randomUUID } from "node:crypto";

export type Row = Record<string, unknown>;
export type SupabaseError = { message: string; code?: string };
export type SupabaseResult = {
  data: Row | Row[] | null;
  error: SupabaseError | null;
  count: number | null;
};

type Unique = { columns: string[]; name: string; where?: (row: Row) => boolean };
type ForeignKey = { columns: string[]; table: string; refColumns: string[] };
/** `uuid` lists the uuid-typed columns: a value that isn't a uuid is an error there (22P02), as in Postgres. */
type TableDef = { key: string[]; unique?: Unique[]; references?: ForeignKey[]; uuid?: string[] };

const UUID_TEXT = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

function badUuid(table: string, column: string, value: unknown): SupabaseError | null {
  if (!TABLES[table]?.uuid?.includes(column) || value == null) return null;
  return typeof value === "string" && UUID_TEXT.test(value)
    ? null
    : { message: `invalid input syntax for type uuid: "${String(value)}"`, code: "22P02" };
}

/** The tables, with the keys and constraints of supabase/migrations (only what the app relies on). */
const TABLES: Record<string, TableDef> = {
  generation_runs: { key: ["id"] },
  feedback_events: { key: ["id"] },
  backlog_items: { key: ["id"] },
  api_cost_rates: { key: ["metric"] },
  itineraries: { key: ["id"] },
  trips: { key: ["id"], uuid: ["id"] },
  trip_members: {
    key: ["trip_id", "uid"],
    uuid: ["trip_id"],
    unique: [{ columns: ["trip_id"], name: "trip_members_one_owner_idx", where: (r) => r.role === "owner" }],
    references: [{ columns: ["trip_id"], table: "trips", refColumns: ["id"] }],
  },
  trip_invites: {
    key: ["trip_id"],
    uuid: ["trip_id"],
    unique: [{ columns: ["token"], name: "trip_invites_token_key" }],
    references: [{ columns: ["trip_id"], table: "trips", refColumns: ["id"] }],
  },
  trip_sources: {
    key: ["id"],
    uuid: ["id", "trip_id", "run_id"],
    unique: [{ columns: ["trip_id", "video_key"], name: "trip_sources_trip_id_video_key_key" }],
    references: [{ columns: ["trip_id"], table: "trips", refColumns: ["id"] }],
  },
  trip_places: {
    key: ["id"],
    uuid: ["id", "trip_id"],
    unique: [{ columns: ["trip_id", "google_place_id"], name: "trip_places_trip_id_google_place_id_key" }],
    references: [{ columns: ["trip_id"], table: "trips", refColumns: ["id"] }],
  },
  place_ratings: {
    key: ["place_id", "uid"],
    uuid: ["trip_id", "place_id"],
    references: [
      { columns: ["trip_id", "place_id"], table: "trip_places", refColumns: ["trip_id", "id"] },
      { columns: ["trip_id", "uid"], table: "trip_members", refColumns: ["trip_id", "uid"] },
    ],
  },
  trip_itineraries: {
    key: ["id"],
    uuid: ["id", "trip_id"],
    unique: [{ columns: ["trip_id", "version"], name: "trip_itineraries_trip_id_version_key" }],
    references: [{ columns: ["trip_id"], table: "trips", refColumns: ["id"] }],
  },
};

/** Do two rows hold the same values in these columns? A null never equals anything (Postgres rule). */
function sameKey(a: Row, b: Row, columns: string[], bColumns: string[] = columns): boolean {
  return columns.every((c, i) => a[c] != null && b[bColumns[i]] != null && a[c] === b[bColumns[i]]);
}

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
  // A copy, so changing the caller's object later never changes the stored row.
  const row: Row = structuredClone(input);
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
    case "trips":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.updated_at ??= now;
      row.destination ??= null;
      row.start_date ??= null;
      row.day_count ??= null;
      row.pace ??= "normal";
      row.status ??= "planning";
      row.summary ??= null;
      break;
    case "trip_members":
      row.joined_at ??= now;
      break;
    case "trip_invites":
      row.created_at ??= now;
      break;
    case "trip_sources":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.updated_at ??= now;
      row.status ??= "queued";
      row.error_code ??= null;
      row.run_id ??= null;
      row.places_found ??= null;
      row.attempts ??= 0;
      break;
    case "trip_places":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.updated_at ??= now;
      row.google_place_id ??= null;
      row.lat ??= null;
      row.lng ??= null;
      row.details ??= {};
      row.source_ids ??= [];
      row.suggested_by ??= null;
      break;
    case "place_ratings":
      row.updated_at ??= now;
      break;
    case "trip_itineraries":
      row.id ??= randomUUID();
      row.created_at ??= now;
      row.params ??= {};
      row.days ??= [];
      row.locked ??= [];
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

function sameColumns(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((c) => b.includes(c));
}

/** The first constraint this row (replacing `previous`, or new) would break, or null. */
function violation(
  tables: Map<string, Row[]>,
  table: string,
  row: Row,
  previous: Row | null
): SupabaseError | null {
  const def = TABLES[table];
  for (const column of def.uuid ?? []) {
    const bad = badUuid(table, column, row[column]);
    if (bad) return bad;
  }
  const others = (tables.get(table) ?? []).filter((r) => r !== previous);
  if (def.key.some((c) => row[c] == null)) {
    return { message: `null value in column "${def.key.find((c) => row[c] == null)}" violates not-null constraint`, code: "23502" };
  }
  if (others.some((r) => sameKey(r, row, def.key))) {
    return { message: `duplicate key value violates unique constraint "${table}_pkey"`, code: "23505" };
  }
  for (const unique of def.unique ?? []) {
    if (unique.where && !unique.where(row)) continue;
    const clash = others.some((r) => (!unique.where || unique.where(r)) && sameKey(r, row, unique.columns));
    if (clash) return { message: `duplicate key value violates unique constraint "${unique.name}"`, code: "23505" };
  }
  for (const fk of def.references ?? []) {
    // MATCH SIMPLE: a foreign key with any null column is not checked.
    if (fk.columns.some((c) => row[c] == null)) continue;
    const parents = tables.get(fk.table) ?? [];
    if (!parents.some((p) => sameKey(row, p, fk.columns, fk.refColumns))) {
      return {
        message: `insert or update on table "${table}" violates foreign key constraint "${table}_${fk.columns.join("_")}_fkey"`,
        code: "23503",
      };
    }
  }
  return null;
}

/** Delete rows and, like `on delete cascade`, every row that references them. */
function cascadeDelete(tables: Map<string, Row[]>, table: string, doomed: Row[]): void {
  if (doomed.length === 0) return;
  const gone = new Set(doomed);
  const rows = tables.get(table) ?? [];
  const kept = rows.filter((r) => !gone.has(r));
  rows.length = 0;
  rows.push(...kept);
  for (const [child, def] of Object.entries(TABLES)) {
    for (const fk of def.references ?? []) {
      if (fk.table !== table) continue;
      const orphans = (tables.get(child) ?? []).filter((r) =>
        doomed.some((parent) => sameKey(r, parent, fk.columns, fk.refColumns))
      );
      cascadeDelete(tables, child, orphans);
    }
  }
}

class QueryBuilder implements PromiseLike<SupabaseResult> {
  private op: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private payload: Row | Row[] | null = null;
  private columns: string | null = null;
  private wantCount = false;
  private headOnly = false;
  private filters: Array<(row: Row) => boolean> = [];
  private ordering: Array<{ column: string; ascending: boolean }> = [];
  private max: number | null = null;
  private skip = 0;
  private singleMode: "one" | "maybe" | null = null;
  private conflictColumns: string[] | null = null;
  /** A filter value Postgres would refuse to parse (a non-uuid for a uuid column). */
  private invalidInput: SupabaseError | null = null;
  private ignoreDuplicates = false;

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
  /**
   * `onConflict` names the columns of the primary key or unique constraint to merge on (default: the
   * primary key). With `ignoreDuplicates`, rows that already exist are left alone and not returned
   * (`on conflict do nothing`).
   */
  upsert(rows: Row | Row[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = "upsert";
    this.payload = rows;
    if (options?.onConflict) {
      this.conflictColumns = options.onConflict.split(",").map((c) => c.trim()).filter(Boolean);
    }
    this.ignoreDuplicates = options?.ignoreDuplicates === true;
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
  private parse(column: string, values: unknown[]) {
    for (const value of values) this.invalidInput ??= badUuid(this.table, column, value);
  }
  eq(column: string, value: unknown) {
    this.parse(column, [value]);
    return this.where((r) => r[column] === value);
  }
  neq(column: string, value: unknown) {
    this.parse(column, [value]);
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
    this.parse(column, values);
    return this.where((r) => values.includes(r[column]));
  }
  is(column: string, value: null | boolean) {
    return this.where((r) => (value === null ? r[column] == null : r[column] === value));
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.ordering.push({ column, ascending: options?.ascending ?? true });
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  /** Rows `from` to `to`, both included, counted from 0. */
  range(from: number, to: number) {
    this.skip = from;
    this.max = to - from + 1;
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
    if (!this.db.rows(this.table)) {
      return this.fail(`relation "public.${this.table}" does not exist`, "42P01");
    }
    if (this.invalidInput) return this.fail(this.invalidInput.message, this.invalidInput.code);
    if (this.op === "select") return this.runOn(this.db.tables());
    // Work on a copy of every table and commit only if the whole request succeeds, so a failed
    // request (one bad row in a batch, a broken foreign key) changes nothing, like Postgres.
    const draft = this.db.snapshot();
    const result = this.runOn(draft);
    if (!result.error) this.db.commit(draft);
    return result;
  }

  private runOn(tables: Map<string, Row[]>): SupabaseResult {
    const rows = tables.get(this.table) as Row[];
    const def = TABLES[this.table];
    const now = new Date().toISOString();
    const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));

    if (this.op === "insert" || this.op === "upsert") {
      const inputs = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
      const target = this.conflictColumns ?? def.key;
      if (this.op === "upsert" && !sameColumns(target, def.key) && !(def.unique ?? []).some((u) => !u.where && sameColumns(u.columns, target))) {
        return this.fail("there is no unique or exclusion constraint matching the ON CONFLICT specification", "42P10");
      }
      const written: Row[] = [];
      for (const input of inputs) {
        const row = withDefaults(this.table, input, now);
        const index = this.op === "upsert" ? rows.findIndex((r) => sameKey(r, row, target)) : -1;
        if (index >= 0) {
          if (this.ignoreDuplicates) continue;
          const merged = withGenerated(this.table, { ...rows[index], ...structuredClone(input) });
          const broken = violation(tables, this.table, merged, rows[index]);
          if (broken) return this.fail(broken.message, broken.code);
          rows[index] = merged;
          written.push(merged);
        } else {
          const broken = violation(tables, this.table, row, null);
          if (broken) return this.fail(broken.message, broken.code);
          rows.push(row);
          written.push(row);
        }
      }
      return this.shape(written);
    }

    if (this.op === "update") {
      const targets = matches();
      for (const row of targets) {
        const next = withGenerated(this.table, { ...row, ...structuredClone(this.payload ?? {}) });
        const broken = violation(tables, this.table, next, row);
        if (broken) return this.fail(broken.message, broken.code);
        Object.assign(row, next);
      }
      return this.shape(targets);
    }

    if (this.op === "delete") {
      const targets = matches();
      cascadeDelete(tables, this.table, targets);
      return this.shape(targets);
    }

    return this.shape(matches());
  }

  /** Apply ordering, limit, projection, counting and single-row rules to a result set. */
  private shape(matched: Row[]): SupabaseResult {
    const count = this.wantCount ? matched.length : null;
    let rows = [...matched];

    if (this.ordering.length > 0) {
      rows.sort((a, b) => {
        for (const { column, ascending } of this.ordering) {
          const order = compare(a[column], b[column]);
          if (order !== 0) return ascending ? order : -order;
        }
        return 0;
      });
    }
    if (this.max !== null) rows = rows.slice(this.skip, this.skip + this.max);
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
    for (const table of Object.keys(TABLES)) this.store.set(table, []);
  }

  from(table: string): QueryBuilder {
    return new QueryBuilder(this, table);
  }

  /** @internal The live rows of a table, or undefined when the table doesn't exist. */
  rows(table: string): Row[] | undefined {
    return this.store.get(table);
  }

  /** @internal Every live table. */
  tables(): Map<string, Row[]> {
    return this.store;
  }

  /** @internal A working copy of every table (row objects copied, values shared) for one request. */
  snapshot(): Map<string, Row[]> {
    const copy = new Map<string, Row[]>();
    for (const [table, rows] of this.store) copy.set(table, rows.map((r) => ({ ...r })));
    return copy;
  }

  /** @internal Make a request's working copy the live data. */
  commit(tables: Map<string, Row[]>): void {
    for (const [table, rows] of tables) {
      const live = this.store.get(table);
      if (!live) continue;
      live.length = 0;
      live.push(...rows);
    }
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
