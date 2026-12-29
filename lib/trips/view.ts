/**
 * Server only. A trip as its page shows it: the trip itself (lib/trips/store.ts) plus who is on it
 * and how everyone voted, with names from the accounts store.
 *
 * Members never see each other's uid or email. Each person gets a key made from the trip and their
 * uid: the same on every request, different on every trip.
 */
import { createHash } from "node:crypto";
import { checkDisplayName } from "../accounts/display-name";
import { userRef } from "../accounts/refs";
import { getTrip, getTripPeople } from "./store";
import type { TripMember, TripView } from "./types";
import type { Votes } from "./votes";

export function memberKey(tripId: string, uid: string): string {
  return createHash("sha256").update(`${tripId}:${uid}`).digest("hex").slice(0, 16);
}

/** The name each person chose for themselves, if any. Never fails: a trip opens without names too. */
async function namesOf(uids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  await Promise.all(
    uids.map(async (uid) => {
      try {
        const name = checkDisplayName((await userRef(uid).get()).data()?.displayName);
        if (name.ok) names.set(uid, name.value);
      } catch {
        // Shown as "Traveller" instead.
      }
    })
  );
  return names;
}

/** Everything the trip page shows, or null unless the caller is a member. */
export async function openTrip(uid: string, tripId: string): Promise<TripView | null> {
  const [trip, people] = await Promise.all([getTrip(uid, tripId), getTripPeople(uid, tripId)]);
  if (!trip || !people) return null;

  const names = await namesOf(people.members.map((m) => m.uid));
  const members: TripMember[] = people.members.map((m) => ({
    key: memberKey(tripId, m.uid),
    name: names.get(m.uid) ?? null,
    role: m.role,
    you: m.uid === uid,
  }));
  const votes: Votes = {};
  for (const { placeId, uid: voter, rating } of people.ratings) {
    (votes[placeId] ??= {})[memberKey(tripId, voter)] = rating;
  }
  return { ...trip, members, votes };
}
