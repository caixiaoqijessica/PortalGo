/**
 * The optional name a person shows on lists they share. Safe in the browser (the account page checks
 * as you type) and on the server (which checks again; the browser's word is never taken).
 *
 * Anyone with a share link sees this name, so it must not carry an email address or a link, and must
 * not pretend to be PortalGo. It is always rendered as plain text.
 */
export const DISPLAY_NAME_MAX = 40;

export type NameCheck = { ok: true; value: string } | { ok: false; message: string };

// Control characters, soft hyphen, zero-width characters, line/paragraph separators and bidirectional
// overrides: invisible, or able to make a name read differently from what it is. Code points, not a
// regex, so the source file holds no invisible characters itself.
const HIDDEN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

export function hasHiddenChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (HIDDEN_RANGES.some(([from, to]) => code >= from && code <= to)) return true;
  }
  return false;
}

const CONTACT_OR_LINK = /@|:\/\/|www\.|\.(com|net|org|io|co|app|dev|me)\b/i;
const OUR_NAME = /portal\s*-?\s*go/i;

export function checkDisplayName(raw: unknown): NameCheck {
  if (typeof raw !== "string") return { ok: false, message: "Enter a name." };
  // Ordinary whitespace (tabs, new lines) becomes one space first, so a pasted name still works.
  const value = raw.normalize("NFC").replace(/[ \t\r\n]+/g, " ").trim();
  if (!value) return { ok: false, message: "Enter a name, or clear it to show no name." };
  if ([...value].length > DISPLAY_NAME_MAX) {
    return { ok: false, message: `Use ${DISPLAY_NAME_MAX} characters or fewer.` };
  }
  if (hasHiddenChars(value)) return { ok: false, message: "This name has characters we can't show." };
  if (CONTACT_OR_LINK.test(value)) {
    return { ok: false, message: "A name can't contain an email address or a web link." };
  }
  if (OUR_NAME.test(value)) return { ok: false, message: "Please choose a name that isn't PortalGo." };
  return { ok: true, value };
}
