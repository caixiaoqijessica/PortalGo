import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Link2Off } from "lucide-react";
import { JoinTrip } from "@/components/trips/JoinTrip";
import { tripsEnabled } from "@/lib/trips/config";
import { previewInvite } from "@/lib/trips/store";

// No trip name here: chat apps show a link's title to everyone in the chat.
export const metadata: Metadata = {
  title: "You're invited to a trip — PortalGo",
  description: "Add travel videos and vote on places together.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** `/join/{token}`: where an invite link leads. Anyone holding it sees the trip's name, and can sign in and join. */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  // Rendered per request: turning the link off takes effect at once.
  await connection();
  if (!tripsEnabled()) notFound();
  const { token } = await params;
  const invite = await previewInvite(token).catch(() => "unavailable" as const);

  if (invite === "unavailable" || !invite) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
        <Link2Off className="h-12 w-12 text-violet-300 mb-4" aria-hidden />
        <h1 className="text-2xl font-bold text-violet-950 mb-2">
          {invite ? "We couldn't open this invite right now" : "This invite link isn't working"}
        </h1>
        <p className="text-violet-600 mb-6 max-w-md">
          {invite
            ? "Please try again in a moment."
            : "It may have been turned off, or the link may be incomplete. Ask the person who sent it for a new one."}
        </p>
        <Link href="/" className="btn-primary rounded-full px-6 py-3">
          Back to PortalGo
        </Link>
      </main>
    );
  }
  return <JoinTrip token={token} invite={invite} />;
}
