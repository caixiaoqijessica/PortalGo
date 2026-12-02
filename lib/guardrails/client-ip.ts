/**
 * Client IP as seen by the platform's proxy (Vercel overwrites x-forwarded-for).
 * Only trust this behind a proxy you control; elsewhere a client can spoof the header.
 * Returns null when it can't be determined (for example local development).
 */
export function clientIpFromHeaders(headers: Pick<Headers, "get">): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || null;
}
