/**
 * Where the compiled code under test lives. `npm run test:build` compiles lib/, the API routes
 * and the admin actions to CommonJS in .test-build/ (same layout as the source tree), so tests
 * exercise the real modules without a bundler.
 */
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const OUT = path.join(ROOT, ".test-build");

module.exports = { ROOT, OUT };
