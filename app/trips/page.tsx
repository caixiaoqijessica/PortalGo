import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { TripsHome } from "@/components/trips/TripsHome";
import { tripsEnabled } from "@/lib/trips/config";

export const metadata: Metadata = { title: "My trips — PortalGo", robots: { index: false, follow: false } };

/** `/trips`: the signed-in person's trips, and starting a new one. */
export default async function TripsPage() {
  // Rendered per request: whether trips are on is decided when the page is opened, not at build time.
  await connection();
  if (!tripsEnabled()) notFound();
  return <TripsHome />;
}
