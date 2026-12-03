/**
 * In-memory Firestore for tests. It IS the demo mode's Firestore (lib/demo/memory-firestore.ts),
 * so every route and store test also verifies the engine that `npm run demo` runs on.
 *
 * Failure switches for simulating outages: failTransactions, failGets, failBatch, failMetricWrites.
 */
const path = require("node:path");
const { OUT } = require("./paths");

const { MemoryFirestore } = require(path.join(OUT, "lib/demo/memory-firestore.js"));

module.exports = { FakeDb: MemoryFirestore };
