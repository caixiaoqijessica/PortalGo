"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { isVerifiedAccount, useSession } from "@/hooks/useSession";

export function Working({ children }: { children: ReactNode }) {
  return (
    <p className="text-violet-600" role="status">
      <Loader2 className="mr-1 inline h-4 w-4 animate-spin" aria-hidden /> {children}
    </p>
  );
}

export function VerifyFirst({ next }: { next: string }) {
  return (
    <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
      Your email isn&apos;t verified yet. Open the link we emailed you, then{" "}
      <Link href={`/signin?next=${encodeURIComponent(next)}`} className="underline">
        sign in again
      </Link>{" "}
      to use trips.
    </p>
  );
}

/** Shows its children to people with a verified account; sends visitors to sign in and back here. */
export function TripGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const anonymous = session.status === "anonymous";

  useEffect(() => {
    if (anonymous) router.replace(`/signin?next=${encodeURIComponent(pathname)}`);
  }, [anonymous, pathname, router]);

  if (session.status !== "signed-in") {
    return (
      <main className="flex min-h-[50vh] flex-1 items-center justify-center">
        <Working>One moment…</Working>
      </main>
    );
  }
  if (!isVerifiedAccount(session)) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-16">
        <VerifyFirst next={pathname} />
      </main>
    );
  }
  return children;
}
