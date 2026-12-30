/**
 * The browser side of signing in with Firebase Authentication. Every function returns a fresh ID
 * token for the caller to trade for PortalGo's session cookie (lib/auth/session-client.ts), and
 * nothing else is kept: the SDK uses in-memory persistence, so no long-lived provider token ever
 * sits in localStorage or IndexedDB.
 *
 * The Firebase SDK is loaded on first use (dynamic import), so the landing page stays light for
 * the visitors who never sign in. Lives under components/ rather than lib/ because it needs the
 * browser; lib/ is compiled for Node by the test build.
 */
import type { Auth } from "firebase/auth";
import { authEmulatorHost, firebaseClientConfig } from "@/lib/auth/client-config";
import { shouldFallBackToRedirect } from "@/lib/auth/errors";

export type SocialProvider = "google" | "apple";
export type TokenOutcome = { idToken: string } | { redirecting: true };

/** localStorage key holding the address an email link was sent to (the link itself carries none). */
const EMAIL_LINK_KEY = "portalgo_signin_email";

let authPromise: Promise<Auth> | null = null;

/** Is Firebase configured in this build? (False in demo mode: only the demo sign-in is offered.) */
export function providerSignInAvailable(): boolean {
  return firebaseClientConfig() !== null;
}

export function getClientAuth(): Promise<Auth> {
  authPromise ??= (async () => {
    const config = firebaseClientConfig();
    if (!config) throw Object.assign(new Error("Firebase is not configured"), { code: "portalgo/not-configured" });

    const [{ getApp, getApps, initializeApp }, fb] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
    const app = getApps().length ? getApp() : initializeApp(config);

    let auth: Auth;
    try {
      auth = fb.initializeAuth(app, {
        persistence: fb.inMemoryPersistence,
        popupRedirectResolver: fb.browserPopupRedirectResolver,
      });
    } catch {
      auth = fb.getAuth(app); // already initialised (hot reload)
    }

    const emulator = authEmulatorHost();
    if (emulator) {
      try {
        fb.connectAuthEmulator(auth, `http://${emulator}`, { disableWarnings: true });
      } catch {
        // Already connected.
      }
    }
    return auth;
  })().catch((error) => {
    authPromise = null; // allow a retry after a failed load
    throw error;
  });
  return authPromise;
}

const origin = () => window.location.origin;

/** Google or Apple, in a popup; where popups don't work, a full-page redirect if it can work here (finished by finishRedirectSignIn). */
export async function signInWithProvider(kind: SocialProvider): Promise<TokenOutcome> {
  const fb = await import("firebase/auth");
  const auth = await getClientAuth();

  let provider;
  if (kind === "google") {
    provider = new fb.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
  } else {
    provider = new fb.OAuthProvider("apple.com");
    provider.addScope("email");
    provider.addScope("name");
  }

  try {
    const credential = await fb.signInWithPopup(auth, provider);
    return { idToken: await credential.user.getIdToken() };
  } catch (error) {
    const sameSite = firebaseClientConfig()?.authDomain === window.location.host;
    if (!shouldFallBackToRedirect(error, sameSite)) throw error;
    await fb.signInWithRedirect(auth, provider); // navigates away; the promise never settles usefully
    return { redirecting: true };
  }
}

/** On returning from a redirect sign-in: the token if one just completed, otherwise null. */
export async function finishRedirectSignIn(): Promise<{ idToken: string } | null> {
  if (!providerSignInAvailable()) return null;
  const fb = await import("firebase/auth");
  const auth = await getClientAuth();
  const credential = await fb.getRedirectResult(auth);
  return credential ? { idToken: await credential.user.getIdToken() } : null;
}

/** Email the person a sign-in link; remember the address so the same browser can finish without asking. */
export async function sendEmailLink(email: string, next: string): Promise<void> {
  const fb = await import("firebase/auth");
  const auth = await getClientAuth();
  const url = new URL("/signin/complete", origin());
  url.searchParams.set("next", next);
  await fb.sendSignInLinkToEmail(auth, email, { url: url.toString(), handleCodeInApp: true });
  try {
    localStorage.setItem(EMAIL_LINK_KEY, email);
  } catch {
    // Storage blocked: the completion page will simply ask for the address.
  }
}

export function rememberedLinkEmail(): string | null {
  try {
    return localStorage.getItem(EMAIL_LINK_KEY);
  } catch {
    return null;
  }
}

export async function isEmailLink(href: string): Promise<boolean> {
  if (!providerSignInAvailable()) return false;
  const fb = await import("firebase/auth");
  return fb.isSignInWithEmailLink(await getClientAuth(), href);
}

export async function completeEmailLink(email: string, href: string): Promise<{ idToken: string }> {
  const fb = await import("firebase/auth");
  const auth = await getClientAuth();
  const credential = await fb.signInWithEmailLink(auth, email, href);
  try {
    localStorage.removeItem(EMAIL_LINK_KEY);
  } catch {
    // Nothing to clean up.
  }
  return { idToken: await credential.user.getIdToken() };
}

export async function signInWithPassword(email: string, password: string): Promise<{ idToken: string }> {
  const fb = await import("firebase/auth");
  const credential = await fb.signInWithEmailAndPassword(await getClientAuth(), email, password);
  return { idToken: await credential.user.getIdToken() };
}

/** Create a password account and send the verification email. The account is not verified yet. */
export async function signUpWithPassword(email: string, password: string): Promise<{ idToken: string }> {
  const fb = await import("firebase/auth");
  const credential = await fb.createUserWithEmailAndPassword(await getClientAuth(), email, password);
  await fb.sendEmailVerification(credential.user, { url: `${origin()}/signin` });
  return { idToken: await credential.user.getIdToken() };
}

/** Send the verification email again to whoever just signed in on this page. */
export async function resendVerification(): Promise<boolean> {
  const fb = await import("firebase/auth");
  const user = (await getClientAuth()).currentUser;
  if (!user) return false;
  await fb.sendEmailVerification(user, { url: `${origin()}/signin` });
  return true;
}

/** Always succeeds from the caller's view: the answer must not reveal whether the address has an account. */
export async function sendPasswordReset(email: string): Promise<void> {
  const fb = await import("firebase/auth");
  try {
    await fb.sendPasswordResetEmail(await getClientAuth(), email, { url: `${origin()}/signin` });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "auth/user-not-found") return; // same outcome as success
    throw error;
  }
}

/** Drop the provider's user from memory once PortalGo has its own session. */
export async function forgetProviderUser(): Promise<void> {
  if (!authPromise) return;
  try {
    const fb = await import("firebase/auth");
    await fb.signOut(await getClientAuth());
  } catch {
    // Nothing useful to do: the in-memory user disappears on the next page load anyway.
  }
}
