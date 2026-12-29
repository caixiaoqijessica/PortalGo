/**
 * What the BROWSER knows about accounts: is the feature on, and how to reach Firebase Authentication.
 * All of it is public by design (the Firebase web config identifies the project, it does not grant
 * access; Firestore is closed to browsers by firestore.rules and Admin-only access).
 *
 * `process.env.NEXT_PUBLIC_*` is replaced at build time only when written out in full, which is why
 * `publicAuthEnv()` lists every variable by name instead of reading `process.env` dynamically.
 */

export type PublicAuthEnv = {
  NEXT_PUBLIC_ACCOUNTS_ENABLED?: string;
  NEXT_PUBLIC_FIREBASE_API_KEY?: string;
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?: string;
  NEXT_PUBLIC_FIREBASE_PROJECT_ID?: string;
  NEXT_PUBLIC_FIREBASE_APP_ID?: string;
  NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST?: string;
  NEXT_PUBLIC_SIGN_IN_METHODS?: string;
};

export function publicAuthEnv(): PublicAuthEnv {
  return {
    NEXT_PUBLIC_ACCOUNTS_ENABLED: process.env.NEXT_PUBLIC_ACCOUNTS_ENABLED,
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST,
    NEXT_PUBLIC_SIGN_IN_METHODS: process.env.NEXT_PUBLIC_SIGN_IN_METHODS,
  };
}

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

/** Is the account feature switched on in this build? (The server also needs a backend; see lib/auth/config.ts.) */
export function accountsFlagOn(env: PublicAuthEnv = publicAuthEnv()): boolean {
  return TRUE_VALUES.has((env.NEXT_PUBLIC_ACCOUNTS_ENABLED ?? "").trim().toLowerCase());
}

const SIGN_IN_METHODS = ["google", "apple", "email_link", "password"] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];

/**
 * The methods the sign-in page offers: a comma-separated list, matching what is enabled in the Firebase console, so no
 * button leads to an error. Default: all but Apple, which needs a paid Apple Developer membership.
 */
export function signInMethods(env: PublicAuthEnv = publicAuthEnv()): SignInMethod[] {
  const asked = (env.NEXT_PUBLIC_SIGN_IN_METHODS ?? "").toLowerCase().split(",").map((m) => m.trim());
  const known = SIGN_IN_METHODS.filter((m) => asked.includes(m));
  return known.length ? known : ["google", "email_link", "password"];
}

export type FirebaseClientConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
};

/** The Firebase web config, or null when any part is missing (then only the demo sign-in is offered). */
export function firebaseClientConfig(env: PublicAuthEnv = publicAuthEnv()): FirebaseClientConfig | null {
  const apiKey = env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim();
  const authDomain = env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim();
  const projectId = env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
  const appId = env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim();
  if (!apiKey || !authDomain || !projectId || !appId) return null;
  return { apiKey, authDomain, projectId, appId };
}

/**
 * Host:port of the Firebase Auth Emulator for local testing. Ignored in production builds, so a
 * stray variable can never point a real site's sign-in at another host.
 */
export function authEmulatorHost(
  env: PublicAuthEnv = publicAuthEnv(),
  nodeEnv: string | undefined = process.env.NODE_ENV
): string | null {
  if (nodeEnv === "production") return null;
  const host = env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST?.trim();
  return host && /^[A-Za-z0-9.-]+:\d{2,5}$/.test(host) ? host : null;
}
