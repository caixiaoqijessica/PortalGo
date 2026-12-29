import { truncateText } from "./truncate-text";
import type { ProgressReporter } from "./generation-progress";
import { needsVisionFallback } from "./vision-fallback";
import { recordIssue } from "./observability/record";
import { fetchWithTimeout } from "./http";
import { detectVideoPlatform } from "./url-utils";
import { fetchVideoPage } from "./video-fetch";

/** Hard cap per TikTok request so a stalled page can't eat the run's time budget. */
const TIKTOK_TIMEOUT_MS = 12_000;

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export type TikTokContent = {
  resolvedUrl: string;
  description: string;
  author?: string;
  authorId?: string;
  hashtags: string[];
  musicTitle?: string;
  onScreenText?: string;
  sourceText: string;
};

function extractHashtags(text: string): string[] {
  const matches = text.match(/#[\w\u0080-\uFFFF]+/g);
  if (!matches) return [];
  return [...new Set(matches.map((t) => t.slice(1)))];
}

function dig(obj: unknown, ...keys: string[]): unknown {
  let current: unknown = obj;
  for (const key of keys) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function itemStructFromUniversalData(data: unknown): Record<string, unknown> | null {
  const fromDetail = dig(data, "__DEFAULT_SCOPE__", "webapp.video-detail", "itemInfo", "itemStruct");
  if (fromDetail && typeof fromDetail === "object") {
    return fromDetail as Record<string, unknown>;
  }

  const fromReflow = dig(
    data,
    "__DEFAULT_SCOPE__",
    "webapp.reflow.video.detail",
    "itemInfo",
    "itemStruct"
  );
  if (fromReflow && typeof fromReflow === "object") {
    return fromReflow as Record<string, unknown>;
  }

  return null;
}

function itemFromSigiState(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== "object") return null;
  const itemModule = (data as Record<string, unknown>).ItemModule;
  if (!itemModule || typeof itemModule !== "object") return null;
  const first = Object.values(itemModule as Record<string, unknown>)[0];
  if (first && typeof first === "object") {
    return first as Record<string, unknown>;
  }
  return null;
}

function parseEmbeddedJson(html: string, id: string): unknown | null {
  const pattern = new RegExp(
    `<script[^>]+id="${id}"[^>]*>([\\s\\S]*?)</script>`,
    "i"
  );
  const match = html.match(pattern);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]);
  } catch (err) {
    recordIssue("caption", "PLATFORM_PARSE_FAILED", `${id}: ${err}`);
    return null;
  }
}

function parseSigiState(html: string): unknown | null {
  const match = html.match(/<script[^>]*id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]);
  } catch (err) {
    recordIssue("caption", "PLATFORM_PARSE_FAILED", `SIGI_STATE: ${err}`);
    return null;
  }
}

function buildSourceText(parts: {
  description: string;
  hashtags: string[];
  author?: string;
  musicTitle?: string;
  oembedTitle?: string;
  onScreenText?: string;
}): string {
  const blocks: string[] = [];

  if (parts.oembedTitle?.trim()) {
    blocks.push(`Title: ${parts.oembedTitle.trim()}`);
  }
  if (parts.author?.trim()) {
    blocks.push(`Creator: @${parts.author.replace(/^@/, "")}`);
  }
  if (parts.description.trim()) {
    blocks.push(`Caption:\n${parts.description.trim()}`);
  }
  if (parts.hashtags.length > 0) {
    blocks.push(`Hashtags: ${parts.hashtags.map((h) => `#${h}`).join(" ")}`);
  }
  if (parts.musicTitle?.trim()) {
    blocks.push(`Music: ${parts.musicTitle.trim()}`);
  }
  if (parts.onScreenText?.trim()) {
    blocks.push(`On-screen text:\n${parts.onScreenText.trim()}`);
  }

  return blocks.join("\n\n");
}

async function appendVisionIfNeeded(
  resolvedUrl: string,
  caption: string,
  captionHint: string,
  onProgress?: ProgressReporter
): Promise<string | undefined> {
  if (!needsVisionFallback("tiktok", caption)) return undefined;

  const { fetchVideoOnScreenText } = await import("./video-vision");
  const result = await fetchVideoOnScreenText(
    resolvedUrl,
    captionHint,
    onProgress
  );
  return result?.text;
}

async function fetchOembedTitle(videoUrl: string): Promise<string | undefined> {
  try {
    const endpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(videoUrl)}`;
    const response = await fetchWithTimeout(
      endpoint,
      {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      },
      { timeoutMs: TIKTOK_TIMEOUT_MS }
    );
    if (!response.ok) {
      recordIssue(
        "caption",
        "OEMBED_UNAVAILABLE",
        `tiktok oembed HTTP ${response.status}`
      );
      return undefined;
    }
    const data = (await response.json()) as { title?: string; author_name?: string };
    return data.title?.trim() || undefined;
  } catch (err) {
    recordIssue("caption", "OEMBED_UNAVAILABLE", err);
    return undefined;
  }
}

async function resolveTikTokUrl(videoUrl: string): Promise<string> {
  try {
    // Follows short links (vm.tiktok.com/...) to the canonical page, but only through hosts on
    // the video-site allow-list: a redirect anywhere else is refused before it is requested.
    const { response, finalUrl } = await fetchVideoPage(
      videoUrl,
      {
        headers: {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        next: { revalidate: 0 },
      },
      { timeoutMs: TIKTOK_TIMEOUT_MS }
    );
    // Only the final URL matters here; free the connection instead of reading the page twice.
    await response.body?.cancel().catch(() => undefined);
    return finalUrl;
  } catch (err) {
    // Fall back to the original URL; the page fetch below reports its own failure.
    recordIssue("caption", "VIDEO_PAGE_UNREACHABLE", err);
    return videoUrl;
  }
}

export async function fetchTikTokContent(
  videoUrl: string,
  onProgress?: ProgressReporter
): Promise<TikTokContent | null> {
  // Decided from the host, not a substring: `https://evil.example/?tiktok.com` is not TikTok.
  if (detectVideoPlatform(videoUrl) !== "tiktok") {
    return null;
  }

  onProgress?.({
    step: "caption",
    message: "Reading TikTok caption…",
    progress: 8,
    detail: "Fetching video page and description",
  });

  const [resolvedUrl, oembedTitle] = await Promise.all([
    resolveTikTokUrl(videoUrl),
    fetchOembedTitle(videoUrl),
  ]);

  let html = "";
  try {
    const { response } = await fetchVideoPage(
      resolvedUrl,
      {
        headers: {
          "User-Agent": BROWSER_UA,
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        next: { revalidate: 0 },
      },
      { timeoutMs: TIKTOK_TIMEOUT_MS }
    );
    if (!response.ok) {
      // 401/403/429 usually means the platform is blocking our server, not a bad link.
      const blocked = [401, 403, 429].includes(response.status);
      recordIssue(
        "caption",
        blocked ? "PLATFORM_BLOCKED" : "VIDEO_PAGE_UNREACHABLE",
        `tiktok page HTTP ${response.status}`
      );
      return null;
    }
    html = await response.text();
  } catch (err) {
    recordIssue("caption", "VIDEO_PAGE_UNREACHABLE", err);
    return null;
  }

  const universal = parseEmbeddedJson(html, "__UNIVERSAL_DATA_FOR_REHYDRATION__");
  const sigi = parseSigiState(html) ?? parseEmbeddedJson(html, "SIGI_STATE");

  const item =
    itemStructFromUniversalData(universal) ?? itemFromSigiState(sigi);

  if (!item) {
    // Page loaded but had none of the embedded data we parse: markup changed or a challenge page.
    recordIssue(
      "caption",
      "PLATFORM_PARSE_FAILED",
      "no video data found in TikTok page"
    );
    const caption = oembedTitle ?? "";
    const captionHint = caption;
    const onScreenText = await appendVisionIfNeeded(
      resolvedUrl,
      caption,
      captionHint,
      onProgress
    );

    const sourceText = buildSourceText({
      description: "",
      hashtags: extractHashtags(oembedTitle ?? ""),
      oembedTitle,
      onScreenText,
    });
    return {
      resolvedUrl,
      description: "",
      hashtags: extractHashtags(oembedTitle ?? ""),
      onScreenText,
      sourceText,
    };
  }

  const description = String(item.desc ?? item.title ?? "").trim();
  const author = String(
    dig(item, "author", "uniqueId") ??
      dig(item, "author", "nickname") ??
      item.author ??
      ""
  ).trim();

  const textExtra = Array.isArray(item.textExtra) ? item.textExtra : [];
  const hashtagNames = textExtra
    .map((t) => {
      const entry = t as Record<string, unknown>;
      if (entry.hashtagName) return String(entry.hashtagName);
      return null;
    })
    .filter((h): h is string => Boolean(h));

  const hashtags = [
    ...new Set([...extractHashtags(description), ...hashtagNames]),
  ];

  const musicTitle = String(dig(item, "music", "title") ?? "").trim() || undefined;

  onProgress?.({
    step: "caption",
    message: "Caption loaded",
    progress: 18,
    detail: description
      ? truncateText(description, 80)
      : "Using video title",
  });

  const caption = description || oembedTitle || "";
  const captionHint = [caption, oembedTitle, ...hashtags.map((h) => `#${h}`)]
    .filter(Boolean)
    .join(" ");

  const onScreenText = await appendVisionIfNeeded(
    resolvedUrl,
    caption,
    captionHint,
    onProgress
  );

  const sourceText = buildSourceText({
    description: caption,
    hashtags,
    author: author || undefined,
    musicTitle,
    oembedTitle,
    onScreenText,
  });

  return {
    resolvedUrl,
    description: caption,
    author: author || undefined,
    hashtags,
    musicTitle,
    onScreenText,
    sourceText,
  };
}
