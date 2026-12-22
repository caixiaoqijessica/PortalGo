/**
 * The public profile's handle (`/u/{handle}`) and bio. Safe in the browser (the profile page checks
 * as you type) and on the server (which checks again; the browser's word is never taken).
 *
 * Anyone with the profile link reads both, so neither may carry an email address or a web link, the
 * handle may not pretend to be PortalGo or one of its pages, and both are always rendered as plain text.
 */
import { hasHiddenChars } from "./display-name";

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 30;
export const BIO_MAX = 160;

/** Most lists one profile shows. Each one is checked against its share record on every view. */
export const MAX_PROFILE_LISTS = 30;

/** Lowercase letters, digits and single hyphens; starts with a letter, ends with a letter or digit. */
const HANDLE_RE = /^[a-z](?:[a-z0-9]|-(?!-))*[a-z0-9]$/;

/** Words that read as PortalGo itself, one of its pages, or its staff. */
const RESERVED = new Set([
  "about", "account", "accounts", "admin", "administrator", "api", "app", "auth", "billing", "blog",
  "contact", "dashboard", "demo", "edit", "help", "home", "login", "logout", "me", "mod", "moderator",
  "new", "null", "official", "places", "privacy", "profile", "profiles", "root", "s", "security",
  "settings", "share", "signin", "signout", "signup", "staff", "support", "system", "team", "terms",
  "u", "undefined", "user", "users", "www",
]);
const OUR_NAME = /portal-?go/;

export type Check = { ok: true; value: string } | { ok: false; message: string };
export type BioCheck = { ok: true; value: string | null } | { ok: false; message: string };

/** Format only, for a value read from a URL or the store: no lookup is worth doing otherwise. */
export function isHandle(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= HANDLE_MIN &&
    value.length <= HANDLE_MAX &&
    HANDLE_RE.test(value) &&
    !RESERVED.has(value) &&
    !OUR_NAME.test(value)
  );
}

/** A handle as a person types it: "@Sam-Eats " becomes "sam-eats", then the rules apply. */
export function checkHandle(raw: unknown): Check {
  if (typeof raw !== "string") return { ok: false, message: "Choose a handle." };
  const value = raw.trim().replace(/^@/, "").toLowerCase();
  if (!value) return { ok: false, message: "Choose a handle." };
  if (value.length < HANDLE_MIN || value.length > HANDLE_MAX) {
    return { ok: false, message: `Use ${HANDLE_MIN} to ${HANDLE_MAX} characters.` };
  }
  if (!HANDLE_RE.test(value)) {
    return {
      ok: false,
      message: "Use letters, numbers and single hyphens, starting with a letter and not ending with a hyphen.",
    };
  }
  if (RESERVED.has(value) || OUR_NAME.test(value)) {
    return { ok: false, message: "That handle is reserved. Please choose another." };
  }
  return { ok: true, value };
}

const LINK = /:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|app|dev|me|ly|gg|tv)\b/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** An optional one-line bio. Empty or null clears it. */
export function checkBio(raw: unknown): BioCheck {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, message: "A bio must be text." };
  const value = raw.normalize("NFC").replace(/[ \t\r\n]+/g, " ").trim();
  if (!value) return { ok: true, value: null };
  if ([...value].length > BIO_MAX) return { ok: false, message: `Use ${BIO_MAX} characters or fewer.` };
  if (hasHiddenChars(value)) return { ok: false, message: "This bio has characters we can't show." };
  if (EMAIL.test(value) || LINK.test(value)) {
    return { ok: false, message: "A bio can't contain an email address or a web link." };
  }
  return { ok: true, value };
}

/** The path a profile opens. */
export function profilePath(handle: string): string {
  return `/u/${handle}`;
}
