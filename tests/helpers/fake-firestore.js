/**
 * In-memory stand-in for the slice of the Firestore Admin API that PortalGo uses.
 *
 * Supports: collection().doc().get/set/update, set with {merge} and {mergeFields},
 * FieldValue.increment (as { __inc: n }), batch(), getAll(), runTransaction() (serialised, so
 * concurrent transactions are isolated like the real thing), and a count() aggregation.
 *
 * Failure switches let tests simulate outages:
 *   failTransactions, failGets, failBatch, failMetricWrites
 */
class FakeDb {
  constructor() {
    this.docs = new Map();
    this.failTransactions = false;
    this.failGets = false;
    this.failBatch = false;
    this.failMetricWrites = false;
    this.chain = Promise.resolve();
    this.auto = 0;
  }

  collection(name) {
    return {
      doc: (id) => new DocRef(this, `${name}/${id ?? `auto${++this.auto}`}`),
      // collection().orderBy(field, dir).limit(n).get(): enough for the audit log. Ties keep
      // insertion order (later first when descending), like a stable index would.
      orderBy: (field, dir = "asc") => ({
        limit: (n) => ({
          get: async () => {
            if (this.failGets) throw new Error("firestore read failed");
            const rows = this.find(`${name}/`).map(([path, value], index) => ({ path, value, index }));
            rows.sort((x, y) => {
              const a = String(x.value[field] ?? ""), b = String(y.value[field] ?? "");
              const byField = a < b ? -1 : a > b ? 1 : 0;
              const order = byField !== 0 ? byField : x.index - y.index;
              return dir === "desc" ? -order : order;
            });
            return {
              docs: rows.slice(0, n).map((r) => ({
                id: r.path.slice(name.length + 1),
                data: () => structuredClone(r.value),
              })),
            };
          },
        }),
      }),
      where: (field, op, value) => ({
        count: () => ({
          get: async () => ({
            data: () => ({
              count: this.find(`${name}/`).filter(
                ([, v]) => op === "==" && v[field] === value
              ).length,
            }),
          }),
        }),
      }),
    };
  }

  getAll(...refs) {
    return Promise.resolve(refs.map((r) => this._snap(r.path)));
  }

  batch() {
    const ops = [];
    return {
      set: (ref, data, opts) => ops.push([ref.path, data, opts]),
      commit: async () => {
        if (this.failBatch) throw new Error("firestore down");
        for (const [p, d, o] of ops) this._write(p, d, o);
      },
    };
  }

  runTransaction(fn) {
    const run = async () => {
      if (this.failTransactions) throw new Error("firestore unavailable");
      const writes = [];
      const tx = {
        getAll: async (...refs) => refs.map((r) => this._snap(r.path)),
        set: (ref, data, opts) => writes.push([ref.path, data, opts]),
      };
      const result = await fn(tx);
      for (const [p, d, o] of writes) this._write(p, d, o);
      return result;
    };
    // Serialise transactions: this is what makes "check all limits, then increment all" atomic.
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  _snap(p) {
    if (this.failGets) throw new Error("firestore read failed");
    const v = this.docs.get(p);
    return { exists: v !== undefined, data: () => (v === undefined ? undefined : { ...v }) };
  }

  _write(p, data, opts) {
    if (this.failMetricWrites && p.startsWith("metric_counters/")) {
      throw new Error("metric write failed");
    }
    if (opts && opts.mergeFields) {
      const next = { ...(this.docs.get(p) ?? {}) };
      for (const k of opts.mergeFields) next[k] = data[k];
      this.docs.set(p, next);
      return;
    }
    const cur = (opts && opts.merge ? this.docs.get(p) : undefined) ?? {};
    const next = { ...cur };
    for (const [k, v] of Object.entries(data)) {
      next[k] = v && typeof v === "object" && "__inc" in v ? Number(cur[k] ?? 0) + v.__inc : v;
    }
    this.docs.set(p, next);
  }

  /** All [path, doc] entries whose path starts with `prefix`. */
  find(prefix) {
    return [...this.docs.entries()].filter(([k]) => k.startsWith(prefix));
  }
}

class DocRef {
  constructor(db, p) {
    this.db = db;
    this.path = p;
  }
  async get() {
    return this.db._snap(this.path);
  }
  async set(data, opts) {
    this.db._write(this.path, data, opts);
  }
  async update(data) {
    if (!this.db.docs.has(this.path)) throw new Error("not found");
    this.db._write(this.path, data, { merge: true });
  }
}

module.exports = { FakeDb };
