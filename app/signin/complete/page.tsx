"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { refreshSession } from "@/hooks/useSession";
import {
  completeEmailLink,
  forgetProviderUser,
  isEmailLink,
  rememberedLinkEmail,
} from "@/components/auth/firebase-actions";
import { firebaseErrorCode, firebaseErrorMessage } from "@/lib/auth/errors";
import { safeNextPath } from "@/lib/auth/next-path";
import { exchangeIdToken } from "@/lib/auth/session-client";
import { trackEvent } from "@/lib/analytics";

type Phase = "checking" | "needs-email" | "signing-in" | "invalid";

/**
 * Where the emailed sign-in link lands. If this is the browser that asked for the link we already know
 * the address and finish at once; on another device (phone opens the link from the laptop's request)
 * we ask for it, which is what proves the person holds both the inbox and the link.
 */
function CompleteView() {
  const router = useRouter();
  const next = safeNextPath(useSearchParams().get("next"), "/");
  const [phase, setPhase] = useState<Phase>("checking");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  async function finish(address: string) {
    setPhase("signing-in");
    setError(null);
    try {
      const { idToken } = await completeEmailLink(address, window.location.href);
      const result = await exchangeIdToken(idToken);
      if (!result.ok) {
        trackEvent("sign_in_failed", { method: "email_link", error_code: result.code ?? "UNKNOWN" });
        setError(result.message);
        setPhase("needs-email");
        return;
      }
      trackEvent("sign_in_succeeded", { method: "email_link" });
      await refreshSession();
      void forgetProviderUser();
      router.replace(next);
    } catch (e) {
      trackEvent("sign_in_failed", { method: "email_link", error_code: firebaseErrorCode(e) || "UNKNOWN" });
      setError(firebaseErrorMessage(e));
      setPhase("needs-email");
    }
  }

  useEffect(() => {
    if (startedRef.current) return; // a link works once; development runs effects twice
    startedRef.current = true;
    void (async () => {
      let valid = false;
      try {
        valid = await isEmailLink(window.location.href);
      } catch {
        valid = false;
      }
      if (!valid) return setPhase("invalid");
      const saved = rememberedLinkEmail();
      if (saved) await finish(saved);
      else setPhase("needs-email");
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="flex-1 flex items-start justify-center px-4 py-12 md:py-20">
      <div className="w-full max-w-md glass-card-strong rounded-3xl p-6 md:p-8 space-y-4 text-center">
        <h1 className="text-2xl font-bold text-violet-950">Finishing your sign-in</h1>

        {(phase === "checking" || phase === "signing-in") && (
          <p className="text-sm text-violet-700" role="status">
            <Loader2 className="inline h-4 w-4 animate-spin mr-1" aria-hidden /> One moment…
          </p>
        )}

        {phase === "needs-email" && (
          <form
            className="space-y-3 text-left"
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) void finish(email.trim());
            }}
          >
            <p className="text-sm text-violet-800">
              Please confirm the email address this link was sent to.
            </p>
            <label className="block">
              <span className="sr-only">Email address</span>
              <input
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-2xl border-2 border-violet-100 bg-white/80 px-4 py-3 text-violet-950 outline-none focus:border-violet-400"
              />
            </label>
            <button type="submit" className="btn-primary w-full rounded-full px-6 py-3">
              Finish signing in
            </button>
          </form>
        )}

        {phase === "invalid" && (
          <p className="text-sm text-violet-800" role="status">
            This sign-in link isn&apos;t valid, or has already been used.{" "}
            <Link href="/signin" className="underline">Request a new one</Link>
          </p>
        )}

        {error && (
          <p className="text-sm font-medium text-rose-600" role="alert">
            {error}{" "}
            <Link href="/signin" className="underline">Start again</Link>
          </p>
        )}
      </div>
    </main>
  );
}

export default function SignInCompletePage() {
  return (
    <Suspense fallback={null}>
      <CompleteView />
    </Suspense>
  );
}
