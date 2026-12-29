import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { SharedListView } from "@/components/share/SharedListView";
import { isShareId } from "@/lib/accounts/limits";
import { getSharedList } from "@/lib/accounts/shares";
import { accountsEnabled } from "@/lib/auth/config";
import { bumpMetric } from "@/lib/metrics/counters";
import { sharedListMetadata } from "@/lib/share/metadata";

type Props = { params: Promise<{ shareId: string }> };

/**
 * One lookup per request, shared by the page and its metadata. "unavailable" (the store is down) is
 * kept apart from "not found", so a passing outage never tells someone their link was turned off.
 */
const load = cache(async (shareId: string) => {
  if (!accountsEnabled() || !isShareId(shareId)) return null;
  try {
    return await getSharedList(shareId);
  } catch {
    return "unavailable" as const;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // Rendered per request, never prerendered or cached: "Stop sharing" must take effect at once.
  await connection();
  const found = await load((await params).shareId);
  if (found === "unavailable") return { title: "PortalGo", robots: { index: false, follow: false } };
  return sharedListMetadata(found?.itinerary ?? null);
}

/** `/s/{shareId}`: a list someone shared. Anyone with the link can open it, and keep it. */
export default async function SharedListPage({ params }: Props) {
  await connection();
  const { shareId } = await params;
  const found = await load(shareId);

  if (found === "unavailable") {
    return (
      <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
        <h1 className="text-2xl font-bold text-violet-950 mb-2">We couldn&apos;t open this list right now</h1>
        <p className="text-violet-600 mb-6 max-w-md">Please try again in a moment.</p>
        <Link href="/" className="btn-primary rounded-full px-6 py-3">
          Back to home
        </Link>
      </main>
    );
  }
  if (!found) notFound();

  // Counting must never slow down or break the page.
  after(() => bumpMetric("shared_list_opened").catch(() => undefined));
  return <SharedListView shareId={shareId} itinerary={found.itinerary} sharedBy={found.sharedBy} plan={found.plan} />;
}
