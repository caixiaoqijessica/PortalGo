/**
 * Page metadata for a share link (`/s/{shareId}`): what a chat app shows when the link is pasted.
 * Pure, so it can be tested without rendering a page.
 *
 * Share links are "anyone with the link", never public listings, so every one of these pages asks
 * search engines not to index or follow it, found or not.
 */
import type { Metadata } from "next";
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
