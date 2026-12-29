"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { List, LogOut, Map as MapIcon, UserRound } from "lucide-react";
import { markSignedOut, useSession } from "@/hooks/useSession";
import { useDemoMode } from "@/hooks/useDemoMode";
import { signOutOnServer } from "@/lib/auth/session-client";
import { trackEvent } from "@/lib/analytics";
import { tripsLinked } from "@/lib/trips/client-config";

/**
 * The corner control on every public page: "Sign in" for visitors, an account menu for people who are
 * signed in. Hidden when accounts are off, on the sign-in pages themselves and in the admin console.
 */
export function AccountMenu() {
  const session = useSession();
  const demo = useDemoMode();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (session.status === "loading") return null;
  if (session.status === "anonymous" && !session.enabled) return null;
  if (pathname.startsWith("/admin") || pathname.startsWith("/signin")) return null;

  // Sit below the demo banner when it is showing.
  const position = `fixed right-3 z-30 ${demo ? "top-10" : "top-3"}`;

  if (session.status === "anonymous") {
    return (
      <div className={position}>
        <Link
          href={`/signin?next=${encodeURIComponent(pathname)}`}
          className="btn-secondary rounded-full px-4 py-2 text-sm font-semibold"
        >
          Sign in
        </Link>
      </div>
    );
  }

  const { email, emailVerified } = session.user;
  const initial = (email ?? "?").charAt(0).toUpperCase();

  async function signOut() {
    setSigningOut(true);
    const result = await signOutOnServer();
    setSigningOut(false);
    if (!result.ok) return; // still signed in; the menu stays open so they can try again
    trackEvent("sign_out");
    markSignedOut();
    setOpen(false);
    if (/^\/(account|trips)/.test(pathname)) router.push("/");
    else router.refresh();
  }

  return (
    <div className={position} ref={wrapper}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className="flex h-10 w-10 items-center justify-center rounded-full glass-card-strong text-sm font-bold text-violet-800 shadow-md"
      >
        {initial}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-64 rounded-2xl glass-card-strong p-2 shadow-xl text-sm text-violet-900"
        >
          <p className="truncate px-3 py-2 font-medium" title={email ?? undefined}>
            {email}
          </p>
          {!emailVerified && (
            <p className="px-3 pb-2 text-xs text-amber-700">
              Verify your email to save lists. Check your inbox, then sign in again.
            </p>
          )}
          <Link
            href="/account"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-violet-50"
          >
            <List className="h-4 w-4" aria-hidden /> My lists
          </Link>
          {tripsLinked() && (
            <Link
              href="/trips"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-violet-50"
            >
              <MapIcon className="h-4 w-4" aria-hidden /> My trips
            </Link>
          )}
          <Link
            href="/account/profile"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-violet-50"
          >
            <UserRound className="h-4 w-4" aria-hidden /> Profile
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={signOut}
            disabled={signingOut}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-violet-50 disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" aria-hidden /> {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      )}
    </div>
  );
}
