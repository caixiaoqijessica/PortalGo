import { readdir } from "fs/promises";
import { join } from "path";
import { spawn } from "child_process";
import ffmpegPath from "@ffmpeg-installer/ffmpeg";
import { recordIssue } from "./observability/record";

const DEFAULT_INTERVAL_SEC = 2;
const DEFAULT_MAX_FRAMES = 20;

/** Frame extraction on a short clip takes seconds; kill ffmpeg if it hangs. */
const FFMPEG_TIMEOUT_MS = 60_000;

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      windowsHide: true,
      timeout: FFMPEG_TIMEOUT_MS,
    });
    let stderr = "";
    proc.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `Command failed (${code})`));
    });
  });
}

/** Length in seconds, or null. ffmpeg prints it, then exits with an error because it was given nothing to do. */
async function videoDuration(videoPath: string): Promise<number | null> {
  const output = await runCommand(ffmpegPath.path, ["-hide_banner", "-i", videoPath]).then(
    () => "",
    (err: Error) => err.message
  );
  const match = output.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

/** Frames from the whole video: `intervalSec` apart, or further when that would pass `maxFrames` before the end. */
export async function extractVideoFrames(
  videoPath: string,
  workDir: string,
  options?: { intervalSec?: number; maxFrames?: number }
): Promise<string[]> {
  const maxFrames = options?.maxFrames ?? DEFAULT_MAX_FRAMES;
  const duration = await videoDuration(videoPath);
  const intervalSec = Math.max(options?.intervalSec ?? DEFAULT_INTERVAL_SEC, (duration ?? 0) / maxFrames);
  const pattern = join(workDir, "frame_%03d.jpg");

  try {
    await runCommand(ffmpegPath.path, [
      "-y",
      "-i",
      videoPath,
      "-vf",
      `fps=1/${intervalSec},scale='min(720,iw)':-1`,
      "-frames:v",
      String(maxFrames),
      "-q:v",
      "3",
      pattern,
    ]);
  } catch (err) {
    recordIssue("vision", "FRAME_EXTRACTION_FAILED", err);
    return [];
  }

  const files = (await readdir(workDir))
    .filter((f) => f.startsWith("frame_") && f.endsWith(".jpg"))
    .sort()
    .map((f) => join(workDir, f));

  return files;
}
