#!/usr/bin/env node
/**
 * What Vercel runs instead of `npm run build` (it prefers the `vercel-build` script).
 *
 * The video downloader (yt-dlp) is a program that youtube-dl-exec fetches when it is installed. Vercel reuses
 * installed packages between builds, so it could stay an old one, or the variant that needs Python, which Vercel's
 * servers don't have. Fetch it on every build, and stop a production build if it can't run: without it, every video that
 * shows its place names only on screen fails quietly.
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");

// The variant with Python built in. The running site reads the same variable, so it has to be set in Vercel.
const NAME = "yt-dlp_linux";

function stop(problem) {
  console.error(problem);
  // A preview still builds without the downloader; the live site must not lose it.
  if (process.env.VERCEL_ENV === "production") process.exit(1);
}

if (process.env.YOUTUBE_DL_FILENAME !== NAME) {
  stop(`Set YOUTUBE_DL_FILENAME=${NAME} in Vercel's environment variables, or videos can't be downloaded.`);
}

const pkg = path.dirname(require.resolve("youtube-dl-exec/package.json"));
const fetched = spawnSync(process.execPath, [path.join(pkg, "scripts", "postinstall.js")], { stdio: "inherit" });
if (fetched.status !== 0) console.warn("Could not fetch yt-dlp; trying the copy that is already here.");

const { YOUTUBE_DL_PATH } = require("youtube-dl-exec").constants;
const check = spawnSync(YOUTUBE_DL_PATH, ["--version"], { encoding: "utf8" });
if (check.status !== 0) {
  stop(`yt-dlp does not run (${YOUTUBE_DL_PATH}): ${check.error?.message ?? check.stderr}`);
} else {
  console.log(`Video downloader: yt-dlp ${check.stdout.trim()}`);
}

const build = spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
process.exit(build.status ?? 1);
