/** Invite links to trips. Pure and client-safe. */

/** 16 random bytes, base64url: unguessable, and short enough for a chat message. */
const TOKEN = /^[A-Za-z0-9_-]{22}$/;

export function isInviteToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}

/** The page an invite link opens. */
export function invitePath(token: string): string {
  return `/join/${token}`;
}
