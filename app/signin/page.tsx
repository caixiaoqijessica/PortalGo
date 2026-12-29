"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Mail } from "lucide-react";
import { refreshSession, markSignedOut } from "@/hooks/useSession";
import { useDemoMode } from "@/hooks/useDemoMode";
import {
  finishRedirectSignIn,
  forgetProviderUser,
  providerSignInAvailable,
  resendVerification,
  sendEmailLink,
  sendPasswordReset,
  signInWithPassword,
  signInWithProvider,
  signUpWithPassword,
  type SocialProvider,
} from "@/components/auth/firebase-actions";
import { signInMethods } from "@/lib/auth/client-config";
import { firebaseErrorCode, firebaseErrorMessage } from "@/lib/auth/errors";
import { safeNextPath } from "@/lib/auth/next-path";
import {
  demoSignIn,
  exchangeIdToken,
  fetchMe,
  signOutOnServer,
  type MeResult,
} from "@/lib/auth/session-client";
import { trackEvent } from "@/lib/analytics";

const METHODS = signInMethods();
const HAS_EMAIL = METHODS.includes("email_link") || METHODS.includes("password");

type Method = "google" | "apple" | "email_link" | "password" | "demo";
/** What one sign-in step produced: a token to exchange, or a reason there is nothing to exchange (yet). */
type Step =
  | { idToken: string }
  | { redirecting: true } // the page is navigating to the provider
  | { demo: true } // demo mode: the server signs in the demo traveller
  | { pending: true }; // an email was sent; the person finishes from their inbox
type PasswordMode = "signin" | "signup" | "reset";

const PENDING_METHOD_KEY = "portalgo_signin_method";
const MIN_PASSWORD = 8;

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.9z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.5 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.8V6.5H1.4a12 12 0 0 0 0 11z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.5l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" />
    </svg>
  );
}

function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden fill="currentColor">
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

function SignInView() {
  const router = useRouter();
  const next = safeNextPath(useSearchParams().get("next"), "/");
  const demoMode = useDemoMode();
  const providers = providerSignInAvailable();

  const [me, setMe] = useState<MeResult | null | undefined>(undefined); // undefined = still asking
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [tab, setTab] = useState<"link" | "password">(METHODS.includes("email_link") ? "link" : "password");
  const [passwordMode, setPasswordMode] = useState<PasswordMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const startedRef = useRef(false);

  async function afterExchange(step: { idToken: string } | { demo: true }, method: Method) {
    const result = "demo" in step ? await demoSignIn() : await exchangeIdToken(step.idToken);
    if (!result.ok) {
      trackEvent("sign_in_failed", { method, error_code: result.code ?? "UNKNOWN" });
      setError(result.message);
      return;
    }
    trackEvent("sign_in_succeeded", { method });
    await refreshSession();
    if (result.user.emailVerified) {
      void forgetProviderUser();
      router.replace(next);
      return;
    }
    setUnverified(true);
    setNotice(
      `You're signed in as ${result.user.email}, but that address isn't verified yet. Open the link we emailed you, then sign in again to unlock saved lists.`
    );
  }

  /** Run one sign-in attempt: provider step, then the exchange for PortalGo's session. */
  async function attempt(method: Method, step: () => Promise<Step>) {
    setBusy(method);
    setError(null);
    setNotice(null);
    setUnverified(false);
    trackEvent("sign_in_started", { method });
    try {
      const outcome = await step();
      if ("redirecting" in outcome || "pending" in outcome) return;
      await afterExchange(outcome, method);
    } catch (e) {
      const message = firebaseErrorMessage(e);
      if (message) {
        trackEvent("sign_in_failed", { method, error_code: firebaseErrorCode(e) || "UNKNOWN" });
        setError(message);
      }
    } finally {
      setBusy(null);
    }
  }

  // On arrival: who is already signed in, and did a redirect sign-in just finish?
  useEffect(() => {
    if (startedRef.current) return; // React runs effects twice in development; a redirect result can be read once
    startedRef.current = true;
    void (async () => {
      setMe((await fetchMe()) ?? null);
      let pending: string | null = null;
      try {
        pending = sessionStorage.getItem(PENDING_METHOD_KEY);
      } catch {
        // Storage blocked: analytics will say "google".
      }
      try {
        const done = await finishRedirectSignIn();
        if (done) {
          try {
            sessionStorage.removeItem(PENDING_METHOD_KEY);
          } catch {
            // Nothing to clean up.
          }
          await attempt(pending === "apple" ? "apple" : "google", async () => done);
        }
      } catch (e) {
        const message = firebaseErrorMessage(e);
        if (message) setError(message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const social = (kind: SocialProvider) => () => {
    try {
      sessionStorage.setItem(PENDING_METHOD_KEY, kind);
    } catch {
      // Only used for analytics after a redirect.
    }
    void attempt(kind, () => signInWithProvider(kind));
  };

  const cleanEmail = email.trim();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);

  function submitEmailLink(e: React.FormEvent) {
    e.preventDefault();
    if (!emailOk) return setError("Please enter a valid email address.");
    void attempt("email_link", async (): Promise<Step> => {
      await sendEmailLink(cleanEmail, next);
      setNotice(`We've emailed a sign-in link to ${cleanEmail}. Open it on this device or any other. It works once and expires soon.`);
      return { pending: true };
    });
  }

  function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!emailOk) return setError("Please enter a valid email address.");
    if (passwordMode === "reset") {
      void (async () => {
        setBusy("password");
        setError(null);
        try {
          await sendPasswordReset(cleanEmail);
          setNotice(`If ${cleanEmail} has an account, we've emailed a link to reset the password.`);
        } catch (err) {
          setError(firebaseErrorMessage(err));
        } finally {
          setBusy(null);
        }
      })();
      return;
    }
    if (password.length < MIN_PASSWORD) {
      return setError(
        passwordMode === "signup" ? `Choose a password with at least ${MIN_PASSWORD} characters.` : "Please enter your password."
      );
    }
    void attempt("password", () =>
      passwordMode === "signup" ? signUpWithPassword(cleanEmail, password) : signInWithPassword(cleanEmail, password)
    );
  }

  async function signOutHere() {
    const result = await signOutOnServer();
    if (result.ok) {
      markSignedOut();
      setMe({ enabled: true, signedIn: false });
    } else setError(result.message ?? null);
  }

  const inputClass =
    "w-full rounded-2xl border-2 border-violet-100 bg-white/80 px-4 py-3 text-violet-950 placeholder:text-violet-400/70 outline-none focus:border-violet-400";
  const working = busy !== null;

  return (
    <main className="flex-1 flex items-start justify-center px-4 py-12 md:py-20">
      <div className="w-full max-w-md glass-card-strong rounded-3xl p-6 md:p-8 space-y-5">
        <header className="text-center space-y-1">
          <h1 className="text-2xl font-bold text-violet-950">Sign in to PortalGo</h1>
          <p className="text-sm text-violet-700/80">
            Optional. An account keeps your lists across devices; you can always use PortalGo without one.
          </p>
        </header>

        {me === undefined && (
          <p className="text-center text-sm text-violet-600" role="status">
            <Loader2 className="inline h-4 w-4 animate-spin mr-1" aria-hidden /> One moment…
          </p>
        )}

        {me && !me.enabled && (
          <p className="text-center text-sm text-violet-800" role="status">
            Accounts aren&apos;t available on this site yet.{" "}
            <Link href="/" className="underline">Back to PortalGo</Link>
          </p>
        )}

        {me?.enabled && me.signedIn && me.user?.emailVerified && !unverified && (
          <div className="space-y-3 text-center">
            <p className="text-violet-900">
              You&apos;re signed in as <strong>{me.user?.email}</strong>.
            </p>
            <div className="flex gap-3 justify-center">
              <Link href={next} className="btn-primary rounded-full px-6 py-2.5">Continue</Link>
              <button type="button" onClick={signOutHere} className="btn-secondary rounded-full px-6 py-2.5">
                Sign out
              </button>
            </div>
          </div>
        )}

        {me?.enabled && !(me.signedIn && me.user?.emailVerified) && (
          <>
            {demoMode && (
              <button
                type="button"
                disabled={working}
                onClick={() => void attempt("demo", async () => ({ demo: true }))}
                className="btn-primary w-full rounded-full px-6 py-3 disabled:opacity-60"
              >
                {busy === "demo" ? "Signing in…" : "Continue as demo user"}
              </button>
            )}

            {providers && (
              <>
                {(METHODS.includes("google") || METHODS.includes("apple")) && (
                  <>
                    <div className="space-y-3">
                      {METHODS.includes("google") && (
                        <button
                          type="button"
                          disabled={working}
                          onClick={social("google")}
                          className="btn-secondary w-full rounded-full px-6 py-3 flex items-center justify-center gap-3 disabled:opacity-60"
                        >
                          <GoogleMark /> {busy === "google" ? "Opening Google…" : "Continue with Google"}
                        </button>
                      )}
                      {METHODS.includes("apple") && (
                        <button
                          type="button"
                          disabled={working}
                          onClick={social("apple")}
                          className="btn-secondary w-full rounded-full px-6 py-3 flex items-center justify-center gap-3 disabled:opacity-60"
                        >
                          <AppleMark /> {busy === "apple" ? "Opening Apple…" : "Continue with Apple"}
                        </button>
                      )}
                    </div>

                    {HAS_EMAIL && (
                      <div className="flex items-center gap-3 text-xs text-violet-500" aria-hidden>
                        <span className="h-px flex-1 bg-violet-200" /> or use email <span className="h-px flex-1 bg-violet-200" />
                      </div>
                    )}
                  </>
                )}

                {METHODS.includes("email_link") && METHODS.includes("password") && (
                  <div role="tablist" aria-label="Email sign-in method" className="grid grid-cols-2 rounded-full bg-violet-100/70 p-1 text-sm font-semibold">
                    {(["link", "password"] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        role="tab"
                        aria-selected={tab === t}
                        onClick={() => {
                          setTab(t);
                          setError(null);
                          setNotice(null);
                        }}
                        className={`rounded-full px-3 py-1.5 ${tab === t ? "bg-white text-violet-900 shadow" : "text-violet-600"}`}
                      >
                        {t === "link" ? "Email me a link" : "Use a password"}
                      </button>
                    ))}
                  </div>
                )}

                {HAS_EMAIL && (
                  <form onSubmit={tab === "link" ? submitEmailLink : submitPassword} className="space-y-3" noValidate>
                    <label className="block">
                      <span className="sr-only">Email address</span>
                      <div className="relative">
                        <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-violet-400 pointer-events-none" aria-hidden />
                        <input
                          type="email"
                          autoComplete="email"
                          placeholder="you@example.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className={`${inputClass} pl-12`}
                        />
                      </div>
                    </label>

                    {tab === "password" && passwordMode !== "reset" && (
                      <label className="block">
                        <span className="sr-only">Password</span>
                        <input
                          type="password"
                          autoComplete={passwordMode === "signup" ? "new-password" : "current-password"}
                          placeholder={passwordMode === "signup" ? `Choose a password (${MIN_PASSWORD}+ characters)` : "Password"}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className={inputClass}
                        />
                      </label>
                    )}

                    <button type="submit" disabled={working} className="btn-primary w-full rounded-full px-6 py-3 disabled:opacity-60">
                      {tab === "link"
                        ? busy === "email_link" ? "Sending…" : "Email me a sign-in link"
                        : passwordMode === "reset"
                          ? busy === "password" ? "Sending…" : "Send reset link"
                          : passwordMode === "signup"
                            ? busy === "password" ? "Creating…" : "Create account"
                            : busy === "password" ? "Signing in…" : "Sign in"}
                    </button>

                    {tab === "password" && (
                      <p className="flex flex-wrap justify-between gap-2 text-sm text-violet-700">
                        {passwordMode === "signin" ? (
                          <>
                            <button type="button" className="underline" onClick={() => { setPasswordMode("signup"); setError(null); setNotice(null); }}>
                              Create an account
                            </button>
                            <button type="button" className="underline" onClick={() => { setPasswordMode("reset"); setError(null); setNotice(null); }}>
                              Forgot password?
                            </button>
                          </>
                        ) : (
                          <button type="button" className="underline" onClick={() => { setPasswordMode("signin"); setError(null); setNotice(null); }}>
                            Back to sign in
                          </button>
                        )}
                      </p>
                    )}
                  </form>
                )}
              </>
            )}

            {!demoMode && !providers && (
              <p className="text-center text-sm text-violet-800" role="status">
                Sign-in isn&apos;t set up on this site yet.
              </p>
            )}
          </>
        )}

        {error && (
          <p className="text-sm font-medium text-rose-600" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <div className="space-y-2 text-sm text-violet-900" role="status">
            <p>{notice}</p>
            {unverified && (
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  className="underline"
                  onClick={async () => {
                    try {
                      setNotice((await resendVerification()) ? "We've sent the verification email again." : "Sign in again to resend the verification email.");
                    } catch (e) {
                      setError(firebaseErrorMessage(e));
                    }
                  }}
                >
                  Resend verification email
                </button>
                <Link href={next} className="underline">Continue without verifying</Link>
              </div>
            )}
          </div>
        )}

        <p className="text-center text-xs text-violet-500">
          <Link href="/" className="underline">Back to PortalGo</Link>
        </p>
      </div>
    </main>
  );
}

export default function SignInPage() {
  // useSearchParams needs a Suspense boundary so the rest of the page can be prerendered.
  return (
    <Suspense fallback={null}>
      <SignInView />
    </Suspense>
  );
}
