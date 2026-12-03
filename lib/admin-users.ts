/**
 * Named admin users, roles and what each role may do. Pure: no cookies, no I/O.
 *
 * Why: with one shared token, everyone is the same person, so the audit log can't say who changed
 * what and a read-only colleague can pause production. Each person gets their own token and a role.
 *
 *   ADMIN_USERS="alice:owner:<token>,bob:operator:<token>,carol:viewer:<token>"
 *   ADMIN_TOKEN=<token>      still works: it signs in as the owner "admin"
 *
 * Entries are separated by commas or new lines. A token may contain anything except a comma or
 * new line. Names are lower-case letters, digits, "_" and "-" (max 32). Tokens are at least 16
 * characters and must be unique. A bad entry is ignored and reported in `problems` (never with its
 * token), so a typo can't quietly create a weak account.
 */

import { DEMO_USERS, isDemoMode } from "./demo/mode";

export const ROLES = ["viewer", "operator", "owner"] as const;
export type Role = (typeof ROLES)[number];

export type AdminUser = { name: string; role: Role };
export type ConfiguredUser = AdminUser & { token: string };

const RANK: Record<Role, number> = { viewer: 0, operator: 1, owner: 2 };

export function atLeast(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum];
}

export const MIN_TOKEN_LENGTH = 16;
const NAME_PATTERN = /^[a-z0-9_-]{1,32}$/;
/** The name the legacy single ADMIN_TOKEN signs in as. */
export const LEGACY_ADMIN_NAME = "admin";

export type ParsedUsers = { users: ConfiguredUser[]; problems: string[] };

export function parseAdminUsers(
  env: Record<string, string | undefined> = process.env
): ParsedUsers {
  const users: ConfiguredUser[] = [];
  const problems: string[] = [];
  const names = new Set<string>();
  const tokens = new Set<string>();

  const entries = (env.ADMIN_USERS ?? "")
    .split(/[\n,]+/)
    .map((e) => e.trim())
    .filter(Boolean);

  entries.forEach((entry, index) => {
    const label = `ADMIN_USERS entry ${index + 1}`;
    const first = entry.indexOf(":");
    const second = first < 0 ? -1 : entry.indexOf(":", first + 1);
    if (first < 1 || second < 0) {
      problems.push(`${label} ignored: expected name:role:token.`);
      return;
    }
    const name = entry.slice(0, first);
    const role = entry.slice(first + 1, second);
    const token = entry.slice(second + 1);

    if (!NAME_PATTERN.test(name)) {
      problems.push(`${label} ignored: the name must be 1-32 lower-case letters, digits, "_" or "-".`);
    } else if (!(ROLES as readonly string[]).includes(role)) {
      problems.push(`${label} (${name}) ignored: the role must be viewer, operator or owner.`);
    } else if (token.length < MIN_TOKEN_LENGTH) {
      problems.push(`${label} (${name}) ignored: the token must be at least ${MIN_TOKEN_LENGTH} characters.`);
    } else if (names.has(name)) {
      problems.push(`${label} (${name}) ignored: the name is already used.`);
    } else if (tokens.has(token)) {
      problems.push(`${label} (${name}) ignored: its token is already used by another user.`);
    } else {
      names.add(name);
      tokens.add(token);
      users.push({ name, role: role as Role, token });
    }
  });

  // The original single token keeps working, as the owner, unless it would clash.
  const legacy = env.ADMIN_TOKEN?.trim();
  if (legacy && legacy.length >= MIN_TOKEN_LENGTH) {
    if (names.has(LEGACY_ADMIN_NAME)) {
      problems.push(`ADMIN_TOKEN ignored: ADMIN_USERS already defines a user named "${LEGACY_ADMIN_NAME}".`);
    } else if (tokens.has(legacy)) {
      problems.push("ADMIN_TOKEN ignored: the same token is already used by a user in ADMIN_USERS.");
    } else {
      users.push({ name: LEGACY_ADMIN_NAME, role: "owner", token: legacy });
    }
  }

  // Demo mode with nothing configured: the published demo accounts (see lib/demo/mode.ts).
  if (users.length === 0 && isDemoMode(env)) {
    return { users: DEMO_USERS.map((u) => ({ ...u })), problems };
  }

  return { users, problems };
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export type Permission =
  | "view"
  | "triage"
  | "pause"
  | "resume"
  | "experiment"
  | "experiment_high"
  | "undo";

/** The least-privileged role that may do each thing. */
const REQUIRED_ROLE: Record<Permission, Role> = {
  view: "viewer",
  triage: "operator",
  pause: "operator",
  resume: "operator",
  experiment: "operator",
  // Sending most users to an unproven arm is the riskiest routine change: owners only.
  experiment_high: "owner",
  undo: "operator",
};

export function can(role: Role, permission: Permission): boolean {
  return atLeast(role, REQUIRED_ROLE[permission]);
}

/** Above this share of users in treatment, a change needs the owner and a typed confirmation. */
export const HIGH_ALLOCATION_PERCENT = 50;

export function experimentPermission(percent: number): Permission {
  return percent > HIGH_ALLOCATION_PERCENT ? "experiment_high" : "experiment";
}
