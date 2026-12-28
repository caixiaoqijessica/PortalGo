const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const ffmpeg = require("@ffmpeg-installer/ffmpeg").path;
const { OUT } = require("../helpers/paths");
const { extractVideoFrames } = require(path.join(OUT, "lib/video-frames.js"));

/** A tiny video, black until `whiteFrom` seconds and white after. */
function makeVideo(file, seconds, whiteFrom) {
  const made = spawnSync(ffmpeg, [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", `color=black:s=64x64:r=5:d=${whiteFrom}`,
    "-f", "lavfi", "-i", `color=white:s=64x64:r=5:d=${seconds - whiteFrom}`,
    "-filter_complex", "[0][1]concat=n=2", file,
  ]);
  assert.equal(made.status, 0, String(made.stderr));
}

function brightness(image) {
  return spawnSync(ffmpeg, ["-loglevel", "error", "-i", image, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "-"]).stdout[0];
}

test("frames cover the whole video, also when it is longer than 20 frames of 2 seconds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portalgo-frames-"));
  try {
    for (const [seconds, whiteFrom, expected] of [[90, 80, 20], [10, 7, 5]]) {
      const work = path.join(dir, String(seconds));
      fs.mkdirSync(work);
      makeVideo(path.join(work, "v.mp4"), seconds, whiteFrom);
      const frames = await extractVideoFrames(path.join(work, "v.mp4"), work);
      assert.ok(Math.abs(frames.length - expected) <= 1, `${seconds} s gave ${frames.length} frames`);
      assert.ok(brightness(frames[0]) < 50, "starts at the beginning");
      assert.ok(brightness(frames.at(-1)) > 200, `${seconds} s: the end is included`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
