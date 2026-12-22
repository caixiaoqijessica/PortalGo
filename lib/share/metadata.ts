/**
 * Page metadata for a share link (`/s/{shareId}`) and a public profile (`/u/{handle}`): what a chat
 * app shows when the link is pasted.
 * Pure, so it can be tested without rendering a page.
 *
 * Share links are "anyone with the link", never public listings, so every one of these pages asks
 * search engines not to index or follow it, found or not.
 */
import type { Metadata } from "next";
import type { PublicProfile } from "../accounts/types";
import { isUnknownLocation, resolvePlacesPageTitle } from "../places-list-title";
import type { Itinerary } from "../types";

const NO_INDEX: Metadata["robots"] = { index: false, follow: false, nocache: true };

export function sharedListMetadata(itinerary: Itinerary | null): Metadata {
  if (!itinerary) {
    return { title: "Shared list not found · PortalGo", robots: NO_INDEX };
  }
  const title = resolvePlacesPageTitle(itinerary);
  const count = itinerary.places.filter((p) => !p.isHotel && !p.isActivity).length;
  const where = isUnknownLocation(itinerary.destination) ? "" : ` in ${itinerary.destination.trim()}`;
  const description = `${count} place${count === 1 ? "" : "s"}${where}, shared with PortalGo. Open the list and save it to Google Maps.`;
  return {
    title: `${title} · PortalGo`,
    description,
    robots: NO_INDEX,
    openGraph: { title, description, type: "website", siteName: "PortalGo" },
    twitter: { card: "summary", title, description },
  };
}

/**
 * Page metadata for a public profile (`/u/{handle}`). Profiles are "anyone with the link" too: the
 * person chose to show them, not to be found, so they ask search engines not to index them either.
 */
export function profileMetadata(profile: PublicProfile | null): Metadata {
  if (!profile) {
    return { title: "Profile not found · PortalGo", robots: NO_INDEX };
  }
  const who = profile.name ? `${profile.name} (@${profile.handle})` : `@${profile.handle}`;
  const count = profile.lists.length;
  const description =
    profile.bio ?? `${count} place list${count === 1 ? "" : "s"} on PortalGo. Open one and save it to Google Maps.`;
  return {
    title: `${who} · PortalGo`,
    description,
    robots: NO_INDEX,
    openGraph: { title: who, description, type: "profile", siteName: "PortalGo" },
    twitter: { card: "summary", title: who, description },
  };
}
