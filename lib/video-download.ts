import { readdir } from "fs/promises";
import { join } from "path";
import youtubedl from "youtube-dl-exec";
import ffmpegPath from "@ffmpeg-installer/ffmpeg";
import { recordIssue } from "./observability/record";
import { safeVideoUrl } from "./url-utils";

/** Kill yt-dlp if it hangs; short videos normally download in a few seconds. */
const DOWNLOAD_TIMEOUT_MS = 90_000;

export async function downloadVideoMp4(
  videoUrl: string,
  workDir: string
): Promise<string | null> {
  // yt-dlp will fetch whatever it is given, from any of hundreds of sites. This is the last stop
  // before it runs, so check here as well as upstream, and hand it the normalised URL (which
  // always starts with "http", so it can never be read as a command-line option).
  const safeUrl = safeVideoUrl(videoUrl);
  if (!safeUrl) {
    recordIssue(
      "vision",
      "VIDEO_DOWNLOAD_FAILED",
      "refused to download: not a supported video site"
    );
    return null;
  }

  const outputTemplate = join(workDir, "video.%(ext)s");

  try {
    await youtubedl(
      safeUrl,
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
