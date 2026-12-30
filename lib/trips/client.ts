/**
 * The browser's calls to the trips routes. Client only. Like the account calls (lib/accounts/client.ts),
 * none of these throw: a failure is a value the page can show.
 */
import { request, type Result } from "../accounts/client";
import type { PlaceRating, TripFields, TripSource, TripSummary, TripView } from "./types";

const send = (method: string, body?: unknown): RequestInit =>
  body === undefined
    ? { method }
    : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };

const tripUrl = (id: string, rest = "") => `/api/trips/${encodeURIComponent(id)}${rest}`;

export async function fetchTrips(): Promise<Result<{ trips: TripSummary[] }>> {
  const r = await request<{ trips: TripSummary[] }>("/api/trips");
  return r.ok ? { ok: true, trips: r.data.trips } : r;
}

export async function startTrip(fields: Partial<TripFields>): Promise<Result<{ trip: TripSummary }>> {
  const r = await request<{ trip: TripSummary }>("/api/trips", send("POST", fields));
  return r.ok ? { ok: true, trip: r.data.trip } : r;
}

export async function fetchTrip(id: string): Promise<Result<{ trip: TripView }>> {
  const r = await request<{ trip: TripView }>(tripUrl(id));
  return r.ok ? { ok: true, trip: r.data.trip } : r;
}

export async function changeTrip(id: string, fields: Partial<TripFields>): Promise<Result<{ trip: TripSummary }>> {
  const r = await request<{ trip: TripSummary }>(tripUrl(id), send("PATCH", fields));
  return r.ok ? { ok: true, trip: r.data.trip } : r;
}

export async function removeTrip(id: string): Promise<Result<object>> {
  return request(tripUrl(id), send("DELETE"));
}

export type AddedVideos = {
  added: TripSource[];
  retried: TripSource[];
  alreadyAdded: string[];
  repeated: string[];
  invalid: string[];
};

export async function addVideos(id: string, links: string): Promise<Result<{ result: AddedVideos }>> {
  const r = await request<AddedVideos>(tripUrl(id, "/sources"), send("POST", { links }));
  return r.ok ? { ok: true, result: r.data } : r;
}

/** Take a video off the trip, with the places only it mentions. */
export async function removeVideo(id: string, sourceId: string): Promise<Result<object>> {
  return request(tripUrl(id, `/sources/${encodeURIComponent(sourceId)}`), send("DELETE"));
}

export async function removePlace(id: string, placeId: string): Promise<Result<object>> {
  return request(tripUrl(id, `/places/${encodeURIComponent(placeId)}`), send("DELETE"));
}

export async function ratePlace(id: string, placeId: string, rating: PlaceRating | null): Promise<Result<object>> {
  return request(tripUrl(id, `/places/${encodeURIComponent(placeId)}/rating`), send("PUT", { rating }));
}

export async function fetchInvite(id: string): Promise<Result<{ token: string | null }>> {
  const r = await request<{ token: string | null }>(tripUrl(id, "/invite"));
  return r.ok ? { ok: true, token: r.data.token } : r;
}

export async function turnInviteOn(id: string): Promise<Result<{ token: string | null }>> {
  const r = await request<{ token: string | null }>(tripUrl(id, "/invite"), send("POST"));
  return r.ok ? { ok: true, token: r.data.token } : r;
}

export async function turnInviteOff(id: string): Promise<Result<object>> {
  return request(tripUrl(id, "/invite"), send("DELETE"));
}

export async function joinTrip(token: string): Promise<Result<{ tripId: string }>> {
  const r = await request<{ tripId: string }>("/api/trips/join", send("POST", { token }));
  return r.ok ? { ok: true, tripId: r.data.tripId } : r;
}

/** Take a member off the trip by their key, or leave it yourself with "me". */
export async function removeMember(id: string, key: string): Promise<Result<object>> {
  return request(tripUrl(id, `/members/${encodeURIComponent(key)}`), send("DELETE"));
}
