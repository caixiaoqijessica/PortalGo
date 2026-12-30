import type { ProgressReporter } from "./generation-progress";
import { needsVisionFallback } from "./vision-fallback";
import { recordIssue } from "./observability/record";
import { detectVideoPlatform } from "./url-utils";
import { fetchWithTimeout } from "./http";

export type VideoPlatform = "youtube" | "tiktok" | "instagram" | "unknown";

export type VideoContext = {
  videoUrl: string;
  platform: VideoPlatform;
  title?: string;
  author?: string;
  description?: string;
  thumbnailUrl?: string;
  sourceText: string;
  hashtags?: string[];
  onScreenText?: string;
  hasOnScreenText?: boolean;
  contentRichness: "rich" | "sparse" | "minimal";
  /** The site told us nothing at all: a private or deleted video, or it refused our server. */
  unreadable?: boolean;
};

export function toExtractionDebug(context: VideoContext) {
  const titleFromSource = context.sourceText.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
  return {
    platform: context.platform,
    caption: context.description || context.title || titleFromSource,
    transcriptSource: "none" as const,
    hasTranscript: false,
    onScreenText: context.onScreenText,
    hasOnScreenText: Boolean(context.onScreenText?.trim()),
    sourceText: context.sourceText,
    capturedAt: new Date().toISOString(),
  };
}

export function detectPlatform(url: string): VideoPlatform {
  return detectVideoPlatform(url);
}

function assessRichness(
  sourceText: string,
  hasOnScreenText?: boolean
): VideoContext["contentRichness"] {
  const trimmed = sourceText.trim();
  if (hasOnScreenText && trimmed.length >= 60) return "rich";
  if (trimmed.length >= 120) return "rich";
  if (trimmed.length >= 40) return "sparse";
  return "minimal";
}

async function appendVision(
  videoUrl: string,
  sourceText: string,
  platform: VideoPlatform,
  caption: string | undefined,
  contextHint: string | undefined,
  onProgress?: ProgressReporter,
  lengthSeconds?: number
): Promise<{ sourceText: string; onScreenText?: string }> {
  if (!needsVisionFallback(platform, caption, lengthSeconds)) {
    return { sourceText };
  }

  const { fetchVideoOnScreenText } = await import("./video-vision");

  try {
    const result = await fetchVideoOnScreenText(
      videoUrl,
      contextHint,
      onProgress
    );
    if (!result?.text) return { sourceText };

    return {
      sourceText: `${sourceText}\n\nOn-screen text:\n${result.text.trim()}`,
      onScreenText: result.text.trim(),
    };
  } catch (err) {
    recordIssue("vision", "VISION_FAILED", err);
    return { sourceText };
  }
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "unknown-host";
  }
}

async function fetchOembed(
  endpoint: string
): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetchWithTimeout(
      endpoint,
      {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      },
      { timeoutMs: 8_000 }
    );
    if (!response.ok) {
      recordIssue(
        "caption",
        "OEMBED_UNAVAILABLE",
        `${hostOf(endpoint)} HTTP ${response.status}`
      );
      return null;
    }
    return (await response.json()) as Record<string, unknown>;
  } catch (err) {
    recordIssue(
      "caption",
      "OEMBED_UNAVAILABLE",
      `${hostOf(endpoint)}: ${err instanceof Error ? err.message : "request failed"}`
    );
    return null;
  }
}

function buildFallbackSource(parts: {
  videoUrl: string;
  title?: string;
  author?: string;
  description?: string;
  hashtags?: string[];
}): string {
  const blocks = [`Video URL: ${parts.videoUrl}`];
  if (parts.title) blocks.push(`Title: ${parts.title}`);
  if (parts.author) blocks.push(`Creator: ${parts.author}`);
  if (parts.description) blocks.push(`Description:\n${parts.description}`);
  if (parts.hashtags?.length) {
    blocks.push(`Hashtags: ${parts.hashtags.map((h) => `#${h}`).join(" ")}`);
  }
  return blocks.join("\n\n");
}

export async function fetchVideoContext(
  videoUrl: string,
  onProgress?: ProgressReporter
): Promise<VideoContext> {
  const platform = detectPlatform(videoUrl);
  const context: VideoContext = {
    videoUrl,
    platform,
    sourceText: "",
    contentRichness: "minimal",
  };

  onProgress?.({
    step: "caption",
    message: "Reading video caption…",
    progress: 5,
    detail: `Platform: ${platform}`,
  });

  if (platform === "tiktok") {
    const { fetchTikTokContent } = await import("./tiktok-content");
    const tiktok = await fetchTikTokContent(videoUrl, onProgress);

    if (tiktok) {
      context.title = tiktok.description.split("\n")[0] || undefined;
      context.author = tiktok.author;
      context.description = tiktok.description;
      context.hashtags = tiktok.hashtags;
      context.sourceText = tiktok.sourceText;
      context.onScreenText = tiktok.onScreenText;
      context.hasOnScreenText = Boolean(tiktok.onScreenText?.trim());
      context.contentRichness = assessRichness(
        tiktok.sourceText,
        context.hasOnScreenText
      );
      context.unreadable = !tiktok.sourceText.trim();
      return context;
    }
  }

  let lengthSeconds: number | undefined;
  if (platform === "youtube") {
    const { fetchYouTubeContent } = await import("./youtube-content");
    const video = await fetchYouTubeContent(videoUrl);
    context.title = video?.title;
    context.author = video?.author;
    context.description = video?.description;
    lengthSeconds = video?.lengthSeconds;
  } else if (platform === "instagram") {
    // Instagram's public answer needs a Meta app, so the video downloader reads the caption.
    const { fetchVideoMetadata } = await import("./video-download");
    const video = await fetchVideoMetadata(videoUrl);
    context.author = video?.author;
    context.description = video?.description;
  }

  const encoded = encodeURIComponent(videoUrl);
  const attempts: string[] = [];
  // Only the title and channel, for when the watch page couldn't be read.
  if (!context.title && !context.description) {
    if (platform === "youtube") attempts.push(`https://www.youtube.com/oembed?url=${encoded}&format=json`);
    if (platform !== "instagram") attempts.push(`https://noembed.com/embed?url=${encoded}`);
  }

  for (const endpoint of attempts) {
    const data = await fetchOembed(endpoint);
    if (!data) continue;

    const title = data.title as string | undefined;
    const author = (data.author_name ?? data.author) as string | undefined;
    const thumbnail = (data.thumbnail_url ?? data.thumbnail) as
      | string
      | undefined;

    if (title) context.title = title;
    if (author) context.author = author;
    if (thumbnail) context.thumbnailUrl = thumbnail;

    if (title || author) break;
  }

  if (!context.title && !context.author && !context.description) {
    recordIssue(
      "caption",
      "VIDEO_PAGE_UNREACHABLE",
      "the site gave no title, author or caption"
    );
  }

  onProgress?.({
    step: "caption",
    message: "Caption loaded",
    progress: 18,
    detail: context.title ?? context.description?.slice(0, 80) ?? "Metadata fetched",
  });

  context.sourceText = buildFallbackSource({
    videoUrl,
    title: context.title,
    author: context.author,
    description: context.description,
    hashtags: context.hashtags,
  });

  const hint = [context.title, context.description, context.author]
    .filter(Boolean)
    .join(" ");

  const withVision = await appendVision(
    videoUrl,
    context.sourceText,
    platform,
    context.description ?? context.title,
    hint,
    onProgress,
    lengthSeconds
  );
  context.sourceText = withVision.sourceText;
  context.onScreenText = withVision.onScreenText;
  context.hasOnScreenText = Boolean(withVision.onScreenText?.trim());

  context.contentRichness = assessRichness(
    context.sourceText,
    context.hasOnScreenText
  );
  context.unreadable =
    !context.title && !context.author && !context.description && !context.hasOnScreenText;

  return context;
}
