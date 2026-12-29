/**
 * Trips: adding up what the members think of each place. Pure and client-safe.
 *
 * A place's score is its "want" votes minus its "skip" votes. "Maybe" and no vote count for nothing
 * either way, so a place nobody has looked at sits between the wanted and the skipped ones.
 */
import type { PlaceRating, TripPlace } from "./types";

/** Each place's votes: place id -> member key -> rating. */
export type Votes = Record<string, Record<string, PlaceRating>>;

export type Tally = { want: number; maybe: number; skip: number; score: number };

export function tally(votes: Votes, placeId: string): Tally {
  const given = Object.values(votes[placeId] ?? {});
  const count = (rating: PlaceRating) => given.filter((r) => r === rating).length;
  const want = count("want");
  const skip = count("skip");
  return { want, maybe: count("maybe"), skip, score: want - skip };
}

/** all: every place; todo: the ones this member hasn't voted on; top: the ones more people want than skip. */
export type PlaceView = "all" | "todo" | "top";

/**
 * The ids to show in a view, in order. "all" and "todo" put places seen in more videos first and
 * don't depend on the votes, so nothing moves while someone is voting; "top" is ranked by score.
 */
export function placeOrder(places: TripPlace[], votes: Votes, view: PlaceView, me: string): string[] {
  const position = new Map(places.map((p, i) => [p.id, i]));
  const bySeen = (a: TripPlace, b: TripPlace) =>
    b.seenIn - a.seenIn || (position.get(a.id) as number) - (position.get(b.id) as number);
  if (view === "top") {
    return places
      .map((place) => ({ place, votes: tally(votes, place.id) }))
      .filter((p) => p.votes.score > 0)
      .sort((a, b) => b.votes.score - a.votes.score || b.votes.want - a.votes.want || bySeen(a.place, b.place))
      .map((p) => p.place.id);
  }
  const shown = view === "todo" ? places.filter((p) => !votes[p.id]?.[me]) : [...places];
  return shown.sort(bySeen).map((p) => p.id);
}

/** The votes with one member's vote on a place changed (null clears it). */
export function withVote(votes: Votes, placeId: string, member: string, rating: PlaceRating | null): Votes {
  const given = { ...votes[placeId] };
  if (rating) given[member] = rating;
  else delete given[member];
  return { ...votes, [placeId]: given };
}
