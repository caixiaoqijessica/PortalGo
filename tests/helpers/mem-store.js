/**
 * In-memory CounterStore with the same contract as the Firestore one: `reserve` increments every
 * counter only if ALL are below their limits. Lets pure limit logic be tested without a database.
 */
class MemStore {
  constructor() {
    this.counts = new Map();
    this.failReads = false;
    this.failWrites = false;
  }
  async reserve(specs) {
    if (this.failWrites) throw new Error("store down");
    for (const s of specs) if ((this.counts.get(s.key) ?? 0) >= s.limit) return { ok: false, key: s.key };
    for (const s of specs) this.counts.set(s.key, (this.counts.get(s.key) ?? 0) + 1);
    return { ok: true };
  }
  async release(keys) {
    for (const k of keys) this.counts.set(k, Math.max(0, (this.counts.get(k) ?? 0) - 1));
  }
  async get(key) {
    if (this.failReads) throw new Error("store down");
    return this.counts.get(key) ?? 0;
  }
}

module.exports = { MemStore };
