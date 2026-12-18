/**
 * Is this request from our own pages? Next.js protects Server Actions against cross-site forgery
 * for us, but plain route handlers get no such protection, and our account routes act on a
 * cookie the browser attaches automatically. So every cookie-authenticated route that changes
 * something must pass this check.
 *
 * Browsers always send `Sec-Fetch-Site` (modern ones) and `Origin` on POST and DELETE. A request
 * with neither is not a browser page and is refused: these routes are not an API for scripts.
 */
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";

  const origin = request.headers.get("origin");
  if (!origin) return false;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = (forwarded || request.headers.get("host") || new URL(request.url).host).toLowerCase();
  return originHost === host;
}
