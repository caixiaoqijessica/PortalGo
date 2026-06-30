import { readdir } from "fs/promises";
import { join } from "path";
import youtubedl from "youtube-dl-exec";
import ffmpegPath from "@ffmpeg-installer/ffmpeg";

export async function downloadVideoMp4(
  videoUrl: string,
  workDir: string
): Promise<string | null> {
  const outputTemplate = join(workDir, "video.%(ext)s");

  try {
    await youtubedl(videoUrl, {
      format: "mp4/best[ext=mp4]/best",
      output: outputTemplate,
      ffmpegLocation: ffmpegPath.path,
      noWarnings: true,
      noCheckCertificates: true,
    });
  } catch {
    return null;
  }

  const files = await readdir(workDir);
  const videoFile = files.find(
    (f) =>
      f.startsWith("video.") && /\.(mp4|mkv|mov|webm)$/i.test(f)
  );
  if (!videoFile) return null;
  return join(workDir, videoFile);
}
