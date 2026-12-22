import { cache } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { MapPin } from "lucide-react";
import { ProfileActions } from "@/components/profile/ProfileActions";
import { sharePath } from "@/lib/accounts/limits";
import { isHandle } from "@/lib/accounts/profile-rules";
import { getPublicProfile } from "@/lib/accounts/profiles";
import { accountsEnabled } from "@/lib/auth/config";
import { bumpMetric } from "@/lib/metrics/counters";
import { isUnknownLocation } from "@/lib/places-list-title";
import { profileMetadata } from "@/lib/share/metadata";

type Props = { params: Promise<{ handle: string }> };

/** One lookup per request, shared by the page and its metadata. An outage is kept apart from "not found". */
const load = cache(async (handle: string) => {
  if (!accountsEnabled() || !isHandle(handle)) return null;
  try {
    return await getPublicProfile(handle);
  } catch {
    return "unavailable" as const;
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // Rendered per request: turning a profile off, or taking a list off it, must take effect at once.
  await connection();
  const found = await load((await params).handle);
  if (found === "unavailable") return { title: "PortalGo", robots: { index: false, follow: false } };
  return profileMetadata(found);
}

function monthName(since: string | null): string | null {
  if (!since) return null;
  const [year, month] = since.split("-").map(Number);
  if (!year || !month) return null;
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** `/u/{handle}`: a person's public profile. Exists only while they have it turned on. */
export default async function ProfilePage({ params }: Props) {
  await connection();
  const { handle } = await params;
  const profile = await load(handle);

  if (profile === "unavailable") {
    return (
      <main className="flex-1 flex flex-col items-center justify-center min-h-[50vh] px-4 text-center">
        <h1 className="text-2xl font-bold text-violet-950 mb-2">We couldn&apos;t open this profile right now</h1>
        <p className="text-violet-600 mb-6 max-w-md">Please try again in a moment.</p>
        <Link href="/" className="btn-primary rounded-full px-6 py-3">
          Back to home
        </Link>
      </main>
    );
  }
  if (!profile) notFound();

  // Counting must never slow down or break the page.
  after(() => bumpMetric("profile_opened").catch(() => undefined));

  const title = profile.name ?? `@${profile.handle}`;
  const since = monthName(profile.since);
  const subtitle = [profile.name ? `@${profile.handle}` : null, since ? `On PortalGo since ${since}` : null]
    .filter(Boolean)
    .join(" · ");
  const initial = (profile.name ?? profile.handle).charAt(0).toUpperCase();

  return (
    <main className="flex-1 px-4 py-10 md:py-16">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="glass-card-strong space-y-5 rounded-3xl p-6 md:p-8">
          <div className="flex items-start gap-4">
            <div
              aria-hidden
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-400 text-2xl font-bold text-white shadow-md"
            >
              {initial}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="break-words text-2xl font-bold text-violet-950 md:text-3xl">{title}</h1>
              {subtitle && <p className="text-sm text-violet-600">{subtitle}</p>}
              {profile.bio && <p className="break-words pt-2 text-violet-800">{profile.bio}</p>}
            </div>
          </div>
          <ProfileActions handle={profile.handle} name={title} listCount={profile.lists.length} />
        </header>

        <section aria-labelledby="lists-heading" className="space-y-3">
          <h2 id="lists-heading" className="text-lg font-bold text-violet-950">
            Lists <span className="font-normal text-violet-500">({profile.lists.length})</span>
          </h2>
          {profile.lists.length === 0 ? (
            <div className="glass-card-strong rounded-2xl p-6 text-center">
              <MapPin className="mx-auto mb-2 h-8 w-8 text-violet-300" aria-hidden />
              <p className="text-violet-700">No lists here yet.</p>
            </div>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {profile.lists.map((list) => {
                const where = isUnknownLocation(list.destination) ? null : list.destination.trim();
                const detail = [where, `${list.placeCount} place${list.placeCount === 1 ? "" : "s"}`]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li key={list.shareId}>
                    <Link
                      href={sharePath(list.shareId)}
                      className="glass-card-strong flex h-full items-start gap-3 rounded-2xl p-4 transition hover:-translate-y-0.5 hover:shadow-lg"
                    >
                      <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-violet-400" aria-hidden />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-violet-950">{list.title || "Untitled list"}</span>
                        <span className="block truncate text-sm text-violet-600">{detail}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <p className="text-center text-sm text-violet-600">
          Turn a travel video into a Google Maps list of your own.{" "}
          <Link href="/" className="font-semibold underline">
            Try PortalGo
          </Link>
        </p>
      </div>
    </main>
  );
}
