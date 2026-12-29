import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { TripPlanner } from "@/components/trips/TripPlanner";
import { tripsEnabled } from "@/lib/trips/config";

export const metadata: Metadata = { title: "Trip — PortalGo", robots: { index: false, follow: false } };

/** `/trips/{id}`: one trip. The page is empty until the API has checked the person is a member. */
export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  if (!tripsEnabled()) notFound();
  return <TripPlanner id={(await params).id} />;
}
