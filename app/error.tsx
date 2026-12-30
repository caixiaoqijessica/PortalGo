"use client";

import { useEffect } from "react";
import Link from "next/link";

/** Shown when a page breaks, instead of a blank screen. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex min-h-[50vh] flex-1 flex-col items-center justify-center px-4 text-center" role="alert">
      <h1 className="mb-2 text-2xl font-bold text-violet-950">Something went wrong</h1>
      <p className="mb-6 max-w-md text-violet-700">This page had a problem. Your saved lists and trips aren&apos;t affected.</p>
      <div className="flex flex-wrap items-center justify-center gap-4">
        <button type="button" onClick={() => retry()} className="btn-primary rounded-full px-6 py-3">Try again</button>
        <Link href="/" className="py-2 font-semibold text-violet-700 underline">Back to PortalGo</Link>
      </div>
    </main>
  );
}
