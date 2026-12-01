import { readdir } from "fs/promises";
import { join } from "path";
import youtubedl from "youtube-dl-exec";
import ffmpegPath from "@ffmpeg-installer/ffmpeg";
import { recordIssue } from "./observability/record";

/** Kill yt-dlp if it hangs; short videos normally download in a few seconds. */
const DOWNLOAD_TIMEOUT_MS = 90_000;

export async function downloadVideoMp4(
  videoUrl: string,
  workDir: string
): Promise<string | null> {
  const outputTemplate = join(workDir, "video.%(ext)s");

  try {
    await youtubedl(
      videoUrl,
      {
        format: "mp4/best[ext=mp4]/best",
        output: outputTemplate,
        ffmpegLocation: ffmpegPath.path,
        noWarnings: true,
        noCheckCertificates: true,
      },
      { timeout: DOWNLOAD_TIMEOUT_MS }
    );
  } catch (err) {
    recordIssue("vision", "VIDEO_DOWNLOAD_FAILED", err);
    return null;
  }

  const files = await readdir(workDir);
  const videoFile = files.find(
    (f) =>
      f.startsWith("video.") && /\.(mp4|mkv|mov|webm)$/i.test(f)
  );
  if (!videoFile) {
    recordIssue(
      "vision",
      "VIDEO_DOWNLOAD_FAILED",
      "downloader finished but produced no video file"
    );
    return null;
  }
  return join(workDir, videoFile);
}
