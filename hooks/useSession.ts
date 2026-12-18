"use client";

import { useSyncExternalStore } from "react";
import { accountsFlagOn } from "@/lib/auth/client-config";
import { fetchMe, type SessionUser } from "@/lib/auth/session-client";

export type SessionState =
  | { status: "loading" }
  | { status: "anonymous"; enabled: boolean }
  | { status: "signed-in"; user: SessionUser };

/** The same value on the server and during hydration, so the first client render matches the HTML. */
const LOADING: SessionState = { status: "loading" };

let state: SessionState = LOADING;
let started = false;
const listeners = new Set<() => void>();

function publish(next: SessionState) {
  state = next;
  listeners.forEach((listener) => listener());
}

/** The companion cookie the server sets while a session exists (see lib/auth/config.ts). */
function hasSignedInHint(): boolean {
  return document.cookie.split("; ").includes("pg_signed_in=1");
}

/** Ask the server who is signed in and update every component that shows it. */
export async function refreshSession(): Promise<void> {
  const me = await fetchMe();
  if (me?.signedIn && me.user) publish({ status: "signed-in", user: me.user });
  else publish({ status: "anonymous", enabled: me?.enabled ?? accountsFlagOn() });
}

/** Call after the server confirmed a sign-out, so the page updates without a reload. */
export function markSignedOut(): void {
  publish({ status: "anonymous", enabled: accountsFlagOn() });
}

function start() {
  if (started) return;
  started = true;
  if (!accountsFlagOn()) {
    publish({ status: "anonymous", enabled: false });
    return;
  }
  // Anonymous visitors never cost a request: only a visible hint cookie triggers the check.
  if (hasSignedInHint()) void refreshSession();
  else publish({ status: "anonymous", enabled: true });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Who is signed in, for showing in the UI. Shared by every component (one request, one answer).
 * This is for display only: the server decides what a session may do on every request.
 */
export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, () => state, () => LOADING);
}

/** True only for a person whose email is verified, the condition for everything account-related. */
export function isVerifiedAccount(session: SessionState): session is { status: "signed-in"; user: SessionUser & { email: string } } {
  return session.status === "signed-in" && session.user.emailVerified && Boolean(session.user.email);
}
