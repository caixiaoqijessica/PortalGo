/**
 * Fetch a video page without ever leaving the supported video sites.
 *
 * `fetch` follows redirects on its own, and by the time it hands back the final URL the request
 * has already been made. So a link on an allowed host that redirects somewhere else (an open
 * redirect, a compromised page) would still make our server call that other place. Here every hop
 * is followed by hand and checked against the same allow-list as the pasted link, *before* it is
 * requested.
 *
 * Server-side only: it exists to protect the server's network position.
 */
import { fetchWithTimeout, type FetchLimits } from "./http";
import { parseVideoUrl } from "./url-utils";

/** Real share links need one or two hops (short link, then the canonical page). */
const MAX_REDIRECTS = 5;

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function hostOf(value: string): string {
  try {
    return new URL(value).host;
  } catch {
    return "invalid-url";
  }
}

export type VideoPageResponse = {
  response: Response;
  /** The URL that actually produced `response`, after any redirects (always on the allow-list). */
  finalUrl: string;
};

export async function fetchVideoPage(
  url: string,
  init: Omit<RequestInit, "redirect"> | undefined,
  limits: FetchLimits
): Promise<VideoPageResponse> {
  const first = parseVideoUrl(url);
  if (!first) {
    throw new Error(`refusing to fetch ${hostOf(url)}: not a supported video site`);
  }
  let current: URL = first;

  for (let hop = 0; ; hop++) {
    const response = await fetchWithTimeout(
      current.href,
      { ...init, redirect: "manual" },
      limits
    );

    const location = REDIRECT_STATUS.has(response.status)
      ? response.headers.get("location")
      : null;
    // Not a redirect (or a redirect with nowhere to go): this is the answer.
    if (!location) return { response, finalUrl: current.href };

    // Free the connection; we only wanted the Location header.
    await response.body?.cancel().catch(() => undefined);

    if (hop >= MAX_REDIRECTS) {
      throw new Error(`too many redirects from ${current.host}`);
    }

    let target: URL | null = null;
    try {
      // A Location can be relative to the page that sent it.
      target = new URL(location, current);
    } catch {
      target = null;
    }
    const next = target ? parseVideoUrl(target.href) : null;
    if (!next) {
      throw new Error(
        `refusing to follow a redirect from ${current.host} to ${
          target?.host ?? "an invalid address"
        }: not a supported video site`
      );
    }
    current = next;
  }
}
