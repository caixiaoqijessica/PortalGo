#!/usr/bin/env node
/**
 * Start PortalGo in DEMO MODE: the real app, on in-memory stores, with synthetic data.
 * No Firebase, Supabase, AI or Google account is needed, and nothing leaves this computer.
 *
 *   npm run demo                 build, then serve on http://localhost:3000
 *   PORT=4000 npm run demo       use another port
 *   npm run demo -- --no-build   reuse the last demo build (skips ~30 s; only if nothing changed)
 *
 * Every external credential is BLANKED for this process (even if it is in your .env.local), so a demo
 * can never write to a real database, spend real API credits or send real analytics events.
 */
const { spawn, spawnSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const NEXT = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const port = process.env.PORT || "3000";
const skipBuild = process.argv.includes("--no-build");

const [major] = process.versions.node.split(".").map(Number);
if (major < 22) {
  console.error(`PortalGo needs Node 22 or newer (you have ${process.versions.node}). Try: nvm use`);
  process.exit(1);
}

// Blank, not delete: Next.js never lets a .env file override a variable that is already set.
const BLANKED = [
  "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
  "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "AI_API_KEY", "AI_BASE_URL", "AI_MODEL", "AI_VISION_MODEL",
  "ZHIPU_API_KEY", "ZHIPU_MODEL", "ZHIPU_VISION_MODEL",
  "GOOGLE_PLACES_API_KEY", "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY",
  "NEXT_PUBLIC_GA_MEASUREMENT_ID",
  "NEXT_PUBLIC_FIREBASE_API_KEY", "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN", "NEXT_PUBLIC_FIREBASE_PROJECT_ID", "NEXT_PUBLIC_FIREBASE_APP_ID", "NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST",
  "ADMIN_TOKEN", "ADMIN_USERS", "CRON_SECRET", "ALERT_WEBHOOK_URL", "ALERT_CONSOLE_URL",
  "GENERATION_ENABLED", "EXPERIMENTS_DISABLED",
];
const env = { ...process.env };
for (const key of BLANKED) env[key] = "";
Object.assign(env, {
  DEMO_MODE: "true",
  // Accounts on, using the in-memory sign-in ("Continue as demo user"); no Firebase project needed.
  NEXT_PUBLIC_ACCOUNTS_ENABLED: "true",
  NEXT_PUBLIC_TRIPS_ENABLED: "true",
  // The research survey and its price points, so those pages have something to show.
  SURVEY_ENABLED: "true",
  PRICE_TEST_POINTS_USD: "3,5,8",
  NEXT_TELEMETRY_DISABLED: "1",
});

function run(args, label) {
  console.log(`\n> ${label}`);
  const result = spawnSync(process.execPath, [NEXT, ...args], { cwd: ROOT, env, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`\n${label} failed. If this is the first run, did you run "npm install"?`);
    process.exit(result.status ?? 1);
  }
}

if (!skipBuild) run(["build"], "Building the demo (about 30 seconds)");

console.log(`
=====================================================================
  PortalGo DEMO MODE: synthetic data, no sign-ups, nothing leaves this computer.

  App:     http://localhost:${port}
  Console: http://localhost:${port}/admin/runs

  Console sign-in (public on purpose, it is sample data):
    owner     demo-owner-token-0001      (can do everything)
    operator  demo-operator-token-0002   (can pause, ramp up to 50%)
    viewer    demo-viewer-token-0003     (read-only)

  Press Ctrl+C to stop. Everything resets when the server restarts.
=====================================================================
`);

const server = spawn(process.execPath, [NEXT, "start", "-p", port], { cwd: ROOT, env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
