import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { ProgressReporter } from "./generation-progress";
import { isZhipuConfigured } from "./zhipu";
import { downloadVideoMp4 } from "./video-download";
import { extractVideoFrames } from "./video-frames";
import { extractOnScreenTextFromFrames } from "./zhipu-vision";
import {
  countApiCall,
  experimentParam,
  recordIssue,
  setRunAttributes,
  timeRemainingMs,
  timeStage,
} from "./observability/record";

/** Don't start the vision fallback with less than this left in the run's time budget. */
const VISION_MIN_REMAINING_MS = 100_000;

export type VisionResult = {
  text: string;
  frameCount: number;
};

function reportVision(
  onProgress: ProgressReporter | undefined,
  message: string,
  progress: number,
  detail?: string
) {
  onProgress?.({
    step: "vision",
    message,
    detail,
    progress,
  });
}

export function fetchVideoOnScreenText(
  videoUrl: string,
  contextHint: string | undefined,
  onProgress?: ProgressReporter
): Promise<VisionResult | null> {
  // Vision runs inside the caption step, so exclude its time from that stage.
  return timeStage(
    "vision",
    () => runVisionPipeline(videoUrl, contextHint, onProgress),
    { excludeFrom: "caption" }
  );
}

async function runVisionPipeline(
  videoUrl: string,
  contextHint: string | undefined,
  onProgress?: ProgressReporter
): Promise<VisionResult | null> {
  if (!isZhipuConfigured()) return null;

  // Vision is the slowest, most expensive step and is optional: skip it rather than risk
  // running out of time for extraction.
  if (timeRemainingMs() < VISION_MIN_REMAINING_MS) {
    recordIssue(
      "vision",
      "DEADLINE_EXCEEDED",
      "skipped on-screen text: not enough time left"
    );
    return null;
  }

  setRunAttributes({ used_vision: true });

  // A folder of its own: several videos of a trip can be processed at the same moment on one server.
  const workDir = await mkdtemp(join(tmpdir(), "portalgo-vision-"));

  try {
    reportVision(
      onProgress,
      "Downloading video for on-screen text…",
      50,
      "Extracting frames from video"
    );

    const videoPath = await downloadVideoMp4(videoUrl, workDir);
    if (!videoPath) {
      reportVision(
        onProgress,
        "Could not download video",
        65,
        "Skipping on-screen text"
      );
      return null;
    }

    // The vision_sampling experiment changes how densely frames are sampled; control passes
    // undefined and keeps the defaults (a frame every 2 s, at most 20, spread over the whole video).
    const intervalSec = experimentParam<number>("vision_sampling", "intervalSec");
    const maxFrames = experimentParam<number>("vision_sampling", "maxFrames");

    reportVision(
      onProgress,
      "Extracting video frames…",
      55,
      "Sampling frames from start to end"
    );

    const frames = await extractVideoFrames(videoPath, workDir, {
      intervalSec,
      maxFrames,
    });
    if (frames.length === 0) {
      reportVision(
        onProgress,
        "No frames extracted",
        65,
        "Skipping on-screen text"
      );
      return null;
    }

    countApiCall("vision_frames", frames.length);

    reportVision(
      onProgress,
      "Reading on-screen text…",
      60,
      `${frames.length} frame(s) → vision model`
    );

    const text = await extractOnScreenTextFromFrames(frames, contextHint);
    if (!text || text.length < 2) {
      reportVision(
        onProgress,
        "No on-screen place names found",
        65,
        "Overlay text may be unreadable"
      );
      return null;
    }

    if (process.env.NODE_ENV === "development") {
      console.log(
        "[vision] on-screen text:",
        text.slice(0, 500) + (text.length > 500 ? "…" : "")
      );
    }

    reportVision(
      onProgress,
      "On-screen text captured",
      68,
      `${text.split("\n").length} line(s) found`
    );

    return { text, frameCount: frames.length };
  } catch (err) {
    recordIssue("vision", "VISION_FAILED", err);
    if (process.env.NODE_ENV === "development") {
      console.error(
        "[vision] failed:",
        err instanceof Error ? err.message : err
      );
    }
    reportVision(
      onProgress,
      "On-screen text failed",
      65,
      err instanceof Error ? err.message : "Vision error"
    );
    return null;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
