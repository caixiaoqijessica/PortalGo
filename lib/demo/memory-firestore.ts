/**
 * In-memory stand-in for the slice of the Firestore Admin API that PortalGo uses.
 *
 * Two jobs, one implementation:
 *  - demo mode (`npm run demo`) runs the app on it, so the product can be shown with no accounts;
 *  - the test suite runs the real stores against it, so every behaviour the demo relies on is tested.
 *
 * Supports: collection().doc().get/set/update/delete, set with {merge} and {mergeFields},
 * FieldValue.increment (as the `{ __inc: n }` marker, see lib/firestore-fields.ts), batch(),
 * getAll(), runTransaction() with getAll/set/delete (serialised, so concurrent transactions are
 * isolated like the real thing), where().count(), orderBy().limit(), limit().
 *
 * The `fail*` switches simulate outages. Tests use them; nothing in the app sets them.
 */

export type Doc = Record<string, unknown>;
type WriteOptions = { merge?: boolean; mergeFields?: string[] };

export type DocSnapshot = { exists: boolean; id: string; data: () => Doc | undefined };

function isIncrement(value: unknown): value is { __inc: number } {
  return typeof value === "object" && value !== null && "__inc" in value;
}

export class MemoryFirestore {
  readonly docs = new Map<string, Doc>();

  /** Fault injection (tests): each makes the matching operation throw. */
  failTransactions = false;
  failGets = false;
  failBatch = false;
  failMetricWrites = false;

  private chain: Promise<unknown> = Promise.resolve();
  private auto = 0;

  collection(name: string) {
    const rowsOf = () => this.find(`${name}/`).map(([path, value], index) => ({ path, value, index }));
    const toDocs = (rows: ReturnType<typeof rowsOf>) =>
      rows.map((r) => ({
        id: r.path.slice(name.length + 1),
        exists: true,
        data: () => structuredClone(r.value),
      }));

    return {
      doc: (id?: string) => new DocRef(this, `${name}/${id ?? `auto${++this.auto}`}`),

      limit: (n: number) => ({
        get: async () => {
          if (this.failGets) throw new Error("firestore read failed");
          return { docs: toDocs(rowsOf().slice(0, n)) };
        },
      }),

      // orderBy(field, dir).limit(n).get(): enough for the audit log. Ties keep insertion order
      // (later first when descending), like a stable index would.
      orderBy: (field: string, dir: "asc" | "desc" = "asc") => ({
        limit: (n: number) => ({
          get: async () => {
            if (this.failGets) throw new Error("firestore read failed");
            const rows = rowsOf();
            rows.sort((x, y) => {
              const a = String(x.value[field] ?? "");
              const b = String(y.value[field] ?? "");
              const byField = a < b ? -1 : a > b ? 1 : 0;
              const order = byField !== 0 ? byField : x.index - y.index;
              return dir === "desc" ? -order : order;
            });
            return { docs: toDocs(rows.slice(0, n)) };
          },
        }),
      }),

      where: (field: string, op: string, value: unknown) => ({
        count: () => ({
          get: async () => ({
            data: () => ({
              count: rowsOf().filter((r) => op === "==" && r.value[field] === value).length,
            }),
          }),
        }),
      }),
    };
  }

  getAll(...refs: DocRef[]): Promise<DocSnapshot[]> {
    return Promise.resolve(refs.map((r) => this._snap(r.path)));
  }

  batch() {
    const ops: Array<[string, Doc, WriteOptions | undefined]> = [];
    return {
      set: (ref: DocRef, data: Doc, opts?: WriteOptions) => {
        ops.push([ref.path, data, opts]);
      },
      commit: async () => {
        if (this.failBatch) throw new Error("firestore down");
        for (const [p, d, o] of ops) this._write(p, d, o);
      },
    };
  }

  runTransaction<T>(
    fn: (tx: {
      getAll: (...refs: DocRef[]) => Promise<DocSnapshot[]>;
      set: (ref: DocRef, data: Doc, opts?: WriteOptions) => void;
      delete: (ref: DocRef) => void;
    }) => Promise<T>
  ): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.failTransactions) throw new Error("firestore unavailable");
      // null data marks a delete. Writes apply in order, only once the function has returned.
      const writes: Array<[string, Doc | null, WriteOptions | undefined]> = [];
      const tx = {
        getAll: async (...refs: DocRef[]) => refs.map((r) => this._snap(r.path)),
        set: (ref: DocRef, data: Doc, opts?: WriteOptions) => {
          writes.push([ref.path, data, opts]);
        },
        delete: (ref: DocRef) => {
          writes.push([ref.path, null, undefined]);
        },
      };
      const result = await fn(tx);
      for (const [p, d, o] of writes) {
        if (d === null) this.docs.delete(p);
        else this._write(p, d, o);
      }
      return result;
    };
    // Serialise transactions: this is what makes "check all limits, then increment all" atomic.
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => undefined);
    return p;
  }

  /** @internal */
  _snap(p: string): DocSnapshot {
    if (this.failGets) throw new Error("firestore read failed");
    const v = this.docs.get(p);
    return {
      exists: v !== undefined,
      id: p.slice(p.lastIndexOf("/") + 1),
      data: () => (v === undefined ? undefined : structuredClone(v)),
    };
  }

  /** @internal */
  _write(p: string, data: Doc, opts?: WriteOptions): void {
    if (this.failMetricWrites && p.startsWith("metric_counters/")) {
      throw new Error("metric write failed");
    }
    if (opts?.mergeFields) {
      const next: Doc = { ...(this.docs.get(p) ?? {}) };
      for (const k of opts.mergeFields) next[k] = data[k];
      this.docs.set(p, next);
      return;
    }
    const cur: Doc = (opts?.merge ? this.docs.get(p) : undefined) ?? {};
    const next: Doc = { ...cur };
    for (const [k, v] of Object.entries(data)) {
      next[k] = isIncrement(v) ? Number(cur[k] ?? 0) + v.__inc : v;
    }
    this.docs.set(p, next);
  }

  /** All [path, doc] entries whose path starts with `prefix`. */
  find(prefix: string): Array<[string, Doc]> {
    return [...this.docs.entries()].filter(([k]) => k.startsWith(prefix));
  }

  /** Forget everything (demo "reset"). */
  clear(): void {
    this.docs.clear();
  }
}

export class DocRef {
  readonly id: string;
  constructor(
    private readonly db: MemoryFirestore,
    readonly path: string
  ) {
    this.id = path.slice(path.lastIndexOf("/") + 1);
  }
  async get(): Promise<DocSnapshot> {
    return this.db._snap(this.path);
  }
  async set(data: Doc, opts?: WriteOptions): Promise<void> {
    this.db._write(this.path, data, opts);
  }
  async update(data: Doc): Promise<void> {
    if (!this.db.docs.has(this.path)) throw new Error("not found");
    this.db._write(this.path, data, { merge: true });
  }
  async delete(): Promise<void> {
    this.db.docs.delete(this.path);
  }
}
