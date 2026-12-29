/** Small texts and links the trip page shows. Pure and client-safe. */
import { describeCode, isErrorCode } from "../observability/error-codes";
import type { AddedVideos } from "./client";
import type { TripMember, TripPlace, TripSource } from "./types";

/** How a member is called on the trip: "You", the name they chose, or "Someone" until they choose one. */
export function memberName(member: Pick<TripMember, "name" | "you">): string {
  return member.you ? "You" : (member.name ?? "Someone");
}

/** The place on Google Maps: the exact place when Google's id is known, otherwise a search for its name. */
export function tripPlaceMapUrl(place: TripPlace, destination: string | null): string {
  const query = destination ? `${place.name}, ${destination}` : place.name;
  const params = new URLSearchParams({ api: "1", query });
  if (place.googlePlaceId) params.set("query_place_id", place.googlePlaceId);
  return `https://www.google.com/maps/search/?${params}`;
}

/** Why a video gave no places, in words. */
export function sourceProblem(source: Pick<TripSource, "errorCode">): string {
  return isErrorCode(source.errorCode)
    ? describeCode(source.errorCode).userMessage
    : "Something went wrong with this video. Please try again.";
}

const videos = (n: number) => `${n} video${n === 1 ? "" : "s"}`;

/** What happened to a batch of links, in one line. */
export function addedMessage(result: AddedVideos): string {
  const { added, retried, alreadyAdded, repeated, invalid } = result;
  const parts: string[] = [];
  if (added.length) parts.push(`Added ${videos(added.length)}.`);
  if (retried.length) parts.push(`Trying ${videos(retried.length)} again.`);
  if (alreadyAdded.length) parts.push(`${videos(alreadyAdded.length)} already on this trip.`);
  if (repeated.length) parts.push(`${videos(repeated.length)} pasted twice.`);
  if (invalid.length) {
    parts.push(
      invalid.length === 1
        ? `"${invalid[0].slice(0, 60)}" isn't a TikTok, Instagram or YouTube link.`
        : `${invalid.length} pieces of text weren't TikTok, Instagram or YouTube links.`
    );
  }
  return parts.join(" ");
}
