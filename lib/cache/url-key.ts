/**
 * Canonical identity of a video link, so the same video pasted in different forms hits the
 * same cache entry. Pure and client-safe.
 *
 *   https://www.tiktok.com/@a/video/123?is_from_webapp=1  ->  tiktok:123
 *   https://youtu.be/ID?si=abc  /  youtube.com/watch?v=ID  /  youtube.com/shorts/ID  ->  youtube:ID
 *   https://www.instagram.com/reel/CODE/?igsh=…  ->  instagram:CODE
 *
 * Short links we can't resolve without a network call (vm.tiktok.com/…) keep host + path.
 * Tracking parameters and fragments are always dropped. IDs stay case-sensitive.
 */
export function canonicalizeVideoUrl(input: string): string {
  const trimmed = input.trim();

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return trimmed.toLowerCase();
  }

  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  const segments = path.split("/").filter(Boolean);

  if (host === "youtu.be" && segments[0]) return `youtube:${segments[0]}`;

  if (host === "youtube.com" || host.endsWith(".youtube.com")) {
    if ((segments[0] === "shorts" || segments[0] === "embed") && segments[1]) {
      return `youtube:${segments[1]}`;
    }
    if (segments[0] === "watch") {
      const v = url.searchParams.get("v");
      if (v) return `youtube:${v}`;
    }
  }

  if (host === "tiktok.com") {
    const at = segments.indexOf("video");
    if (at >= 0 && segments[at + 1]) return `tiktok:${segments[at + 1]}`;
  }

  if (host === "instagram.com") {
    const at = segments.findIndex((s) =>
      ["reel", "reels", "p", "tv"].includes(s)
    );
    if (at >= 0 && segments[at + 1]) return `instagram:${segments[at + 1]}`;
  }

  return `${host}${path}`;
}
