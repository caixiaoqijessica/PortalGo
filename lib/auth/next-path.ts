/**
 * Where to go after signing in. The `next` parameter comes from the address bar, so it must never
 * be able to send someone to another site (an open redirect on a sign-in page is a phishing gift).
 * Only a path on this site is allowed; anything else falls back. Pure and client-safe.
 */
const MAX_LENGTH = 512;

export function safeNextPath(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || raw.length > MAX_LENGTH) return fallback;
  // Must be a path on this site: one leading slash, and not "//host" or "/\host" (browsers treat
  // both as another origin). No control characters or backslashes anywhere.
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return fallback;
  // Never bounce back into the sign-in pages themselves.
  if (raw === "/signin" || raw.startsWith("/signin/") || raw.startsWith("/signin?")) return fallback;
  return raw;
}
