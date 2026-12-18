/**
 * The browser's calls to PortalGo's own account routes. Provider sign-in (Google, Apple, email link,
 * password) happens in the Firebase SDK; this is the step after it, where the browser hands over its
 * fresh ID token and gets the server's session cookie back.
 *
 * Client only. These never throw: a failure is a value the page can show.
 */

export type SessionUser = {
  email: string | null;
  emailVerified: boolean;
  provider?: string;
};

export type ExchangeResult =
  | { ok: true; user: SessionUser }
  | { ok: false; message: string; code?: string };

export type MeResult = { enabled: boolean; signedIn: boolean; user?: SessionUser };

const NETWORK_MESSAGE = "We couldn't reach PortalGo. Check your connection and try again.";
const GENERIC_MESSAGE = "We couldn't sign you in. Please try again.";

async function postForSession(url: string, body?: unknown): Promise<ExchangeResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: NETWORK_MESSAGE, code: "NETWORK_ERROR" };
  }

  let data: { ok?: boolean; user?: SessionUser; error?: string; code?: string } | null = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON (a platform error page, a 404): fall through to the generic message.
  }
  if (response.ok && data?.ok && data.user) return { ok: true, user: data.user };
  return { ok: false, message: data?.error ?? GENERIC_MESSAGE, code: data?.code };
}

/** Trade a freshly issued ID token for PortalGo's session cookie. */
export function exchangeIdToken(idToken: string): Promise<ExchangeResult> {
  return postForSession("/api/auth/session", { idToken });
}

/** Demo mode only: sign in as the demo traveller. */
export function demoSignIn(): Promise<ExchangeResult> {
  return postForSession("/api/auth/demo");
}

/** Sign out of this browser, or (`everywhere`) of every device. */
export async function signOutOnServer(everywhere = false): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetch(`/api/auth/session${everywhere ? "?all=1" : ""}`, { method: "DELETE", cache: "no-store" });
    if (response.ok) return { ok: true };
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, message: data?.error ?? "We couldn't sign you out. Please try again." };
  } catch {
    return { ok: false, message: NETWORK_MESSAGE };
  }
}

/** Who is signed in, or null when the server can't be reached. */
export async function fetchMe(): Promise<MeResult | null> {
  try {
    const response = await fetch("/api/auth/me", { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as MeResult;
  } catch {
    return null;
  }
}
