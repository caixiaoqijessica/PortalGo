/**
 * What a YouTube page says about its video. YouTube's oEmbed answer has only the title and channel; the
 * description, where creators list the places, is in the data embedded in the watch page.
 *
 * Server-side only.
 */
import { recordIssue } from "./observability/record";
import { parseVideoUrl } from "./url-utils";
import { fetchVideoPage } from "./video-fetch";

const TIMEOUT_MS = 12_000;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type YouTubeContent = { title?: string; author?: string; description?: string; lengthSeconds?: number };

/** The video's id from any of YouTube's link shapes, or null for a channel, playlist or search link. */
export function youTubeVideoId(link: string): string | null {
  const url = parseVideoUrl(link);
  if (!url) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const id = url.hostname.endsWith("youtu.be")
    ? parts[0]
    : ["shorts", "live", "embed", "v"].includes(parts[0])
      ? parts[1]
      : url.searchParams.get("v");
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** The JSON string that follows `"key":` somewhere after `from`. */
function stringAfter(html: string, key: string, from = 0): string | undefined {
  const at = html.indexOf(key, from);
  if (at < 0) return undefined;
  const match = /^"(?:[^"\\]|\\.)*"/.exec(html.slice(at + key.length, at + key.length + 40_000));
  if (!match) return undefined;
  try {
    return (JSON.parse(match[0]) as string).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Read the embedded data. YouTube leaves out `videoDetails` when it doubts the visitor, but not the page's own text. */
export function parseWatchPage(html: string): YouTubeContent {
  const details = html.indexOf('"videoDetails":{');
  const inDetails = (key: string) => (details < 0 ? undefined : stringAfter(html, key, details));
  const seconds = Number(inDetails('"lengthSeconds":'));
  return {
    title: inDetails('"title":'),
    author: inDetails('"author":'),
    description:
      inDetails('"shortDescription":') ?? stringAfter(html, '"attributedDescription":{"content":'),
    lengthSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined,
  };
}

export async function fetchYouTubeContent(link: string): Promise<YouTubeContent | null> {
  const id = youTubeVideoId(link);
  if (!id) return null;
  try {
    const { response } = await fetchVideoPage(
      `https://www.youtube.com/watch?v=${id}&hl=en`,
      {
        headers: { "User-Agent": BROWSER_UA, Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" },
        next: { revalidate: 0 },
      },
      { timeoutMs: TIMEOUT_MS }
    );
    if (!response.ok) {
      const blocked = [401, 403, 429].includes(response.status);
      recordIssue(
        "caption",
        blocked ? "PLATFORM_BLOCKED" : "VIDEO_PAGE_UNREACHABLE",
        `youtube page HTTP ${response.status}`
      );
      return null;
    }
    const content = parseWatchPage(await response.text());
    if (!content.title && !content.description) {
      recordIssue("caption", "PLATFORM_PARSE_FAILED", "no video data found in YouTube page");
    }
    return content;
  } catch (err) {
    recordIssue("caption", "VIDEO_PAGE_UNREACHABLE", err);
    return null;
  }
}
