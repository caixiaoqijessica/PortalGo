import { readdir } from "fs/promises";
import { join } from "path";
import youtubedl from "youtube-dl-exec";
import ffmpegPath from "@ffmpeg-installer/ffmpeg";
import { recordIssue } from "./observability/record";
import { safeVideoUrl } from "./url-utils";

/** Kill yt-dlp if it hangs; short videos normally download in a few seconds. */
const DOWNLOAD_TIMEOUT_MS = 90_000;
/** Reading a video's text takes a few seconds; it runs before anything else, so don't wait long. */
const METADATA_TIMEOUT_MS = 25_000;
/** Far more than a short video needs; keeps a feature-length one off the server's small disk. */
const MAX_FILE_SIZE = "120M";

export type VideoMetadata = { description?: string; author?: string };

/** The caption and author of a video, without downloading it. Null when the site won't say. */
export async function fetchVideoMetadata(videoUrl: string): Promise<VideoMetadata | null> {
  const safeUrl = safeVideoUrl(videoUrl);
  if (!safeUrl) return null;
  try {
    const info = (await youtubedl(
      safeUrl,
      { dumpSingleJson: true, skipDownload: true, noPlaylist: true, noWarnings: true },
      { timeout: METADATA_TIMEOUT_MS }
    )) as unknown as { description?: unknown; uploader?: unknown; channel?: unknown } | string;
    if (!info || typeof info !== "object") return null;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    return { description: text(info.description), author: text(info.channel) ?? text(info.uploader) };
  } catch (err) {
    recordIssue("caption", "PLATFORM_BLOCKED", err);
    return null;
  }
}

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
        noPlaylist: true,
        maxFilesize: MAX_FILE_SIZE,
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
