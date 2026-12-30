import type { Metadata } from "next";
import Link from "next/link";
import { MapPin } from "lucide-react";

export const metadata: Metadata = { title: "Page not found — PortalGo" };

export default function NotFound() {
  return (
    <main className="flex min-h-[50vh] flex-1 flex-col items-center justify-center px-4 text-center">
      <MapPin className="mb-4 h-12 w-12 text-violet-300" aria-hidden />
      <h1 className="mb-2 text-2xl font-bold text-violet-950">There&apos;s nothing here</h1>
      <p className="mb-6 max-w-md text-violet-700">This page doesn&apos;t exist, or its link has changed.</p>
      <Link href="/" className="btn-primary rounded-full px-6 py-3">Back to PortalGo</Link>
    </main>
  );
}
