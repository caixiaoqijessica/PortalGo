/**
 * Server-only. Trips in Supabase Postgres (supabase/migrations/20261223000000_trips.sql), through
 * the service-role key, keyed by the Firebase uid of the signed-in person.
 *
 * The database has row-level security on and no policies, so THIS FILE is the access control:
 * every function takes the caller's uid and checks their membership and role before reading or
 * writing anything. Someone who isn't a member gets NOT_FOUND, never FORBIDDEN, so trip ids can't be
 * probed. Expected refusals come back as `{ ok: false, code, message }`; database failures throw,
 * and a route answers 503.
 *
 * Adding videos only records them as queued. Processing them is the background runner's job
 * (workflows/import-trip-videos.ts); it hands each video's places to `savePlacesFromSource`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin, isSupabaseAdminConfigured } from "../supabase/admin";
import { isInviteToken } from "./invite-link";
import { planMerge, type FoundPlace, type PlaceValues, type TripPlaceState } from "./merge";
import {
  can,
  checkLinks,
  checkTripFields,
  isRating,
  isRole,
  MAX_MEMBERS_PER_TRIP,
  MAX_SOURCES_PER_TRIP,
  MAX_TRIPS_PER_ACCOUNT,
  type TripAction,
  type TripFieldCode,
} from "./rules";
import type {
  InvitePreview,
  PlaceRating,
  TripDetail,
  TripFields,
  TripPlace,
  TripRole,
  TripSource,
  TripSummary,
} from "./types";

export type TripErrorCode =
  | TripFieldCode
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "TRIP_LIMIT"
  | "SOURCE_LIMIT"
  | "INVITE_NOT_FOUND"
  | "TRIP_FULL"
  | "NO_LINKS"
  | "TOO_MANY_LINKS";

export type Refusal = { ok: false; code: TripErrorCode; message: string };

const refuse = (code: TripErrorCode, message: string): Refusal => ({ ok: false, code, message });

const NOT_FOUND = refuse("NOT_FOUND", "This trip doesn't exist, or you're not a member of it.");
/** What a route answers when getTrip finds nothing: the same words as every other refusal of a stranger. */
export const TRIP_NOT_FOUND: Refusal = NOT_FOUND;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Is trip storage set up? Without Supabase there are no trips (and none to export or delete). */
export function tripsConfigured(): boolean {
  return isSupabaseAdminConfigured();
}

function db(): SupabaseClient {
  const client = getSupabaseAdmin();
  if (!client) throw new Error("trip storage is not configured");
  return client;
}

/** Log a database failure by operation and code only (Postgres messages can carry values), then throw. */
function failed(op: string, error: PostgrestError | { code?: string; message?: string }): never {
  console.error(JSON.stringify({ event: "trips_store_failed", op, supabase_code: error.code ?? null }));
  throw new Error(`trips ${op} failed`);
}

/** The tables don't exist yet (the migration isn't applied): Postgres's code, and PostgREST's. */
function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

// ---------------------------------------------------------------------------------------------
// Rows

type TripRow = {
  id: string;
  created_at: string;
  updated_at: string;
  owner_uid: string;
  name: string;
  destination: string | null;
  start_date: string | null;
  day_count: number | null;
  pace: TripSummary["pace"];
  status: TripSummary["status"];
};

type SourceRow = {
  id: string;
  created_at: string;
  url: string;
  video_key: string;
  platform: TripSource["platform"];
  status: TripSource["status"];
  error_code: string | null;
  places_found: number | null;
};

type PlaceRow = {
  id: string;
  name: string;
  google_place_id: string | null;
  lat: number | null;
  lng: number | null;
  details: Record<string, unknown> | null;
  source_ids: string[] | null;
};

function toSummary(row: TripRow, role: TripRole): TripSummary {
  return {
    id: row.id,
    name: row.name,
    destination: row.destination ?? null,
    startDate: row.start_date ?? null,
    dayCount: row.day_count ?? null,
    pace: row.pace,
    status: row.status,
    role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSource(row: SourceRow): TripSource {
  return {
    id: row.id,
    url: row.url,
    platform: row.platform,
    status: row.status,
    errorCode: row.error_code ?? null,
    placesFound: row.places_found ?? null,
    createdAt: row.created_at,
  };
}

function toPlace(row: PlaceRow, liveSources: Set<string>): TripPlace {
  return {
    id: row.id,
    name: row.name,
    googlePlaceId: row.google_place_id ?? null,
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    details: row.details ?? {},
    seenIn: (row.source_ids ?? []).filter((id) => liveSources.has(id)).length,
  };
}

/** The columns written from TripFields. */
function fieldColumns(fields: Partial<TripFields>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.name !== undefined) out.name = fields.name;
  if (fields.destination !== undefined) out.destination = fields.destination;
  if (fields.startDate !== undefined) out.start_date = fields.startDate;
  if (fields.dayCount !== undefined) out.day_count = fields.dayCount;
  if (fields.pace !== undefined) out.pace = fields.pace;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Access

/** The caller's role on a trip, or null when they aren't a member (or the id isn't a trip id). */
export async function roleOn(uid: string, tripId: string): Promise<TripRole | null> {
  if (!UUID.test(tripId)) return null;
  const { data, error } = await db()
    .from("trip_members")
    .select("role")
    .eq("trip_id", tripId)
    .eq("uid", uid)
    .maybeSingle();
  if (error) failed("role", error);
  const role = (data as { role?: unknown } | null)?.role;
  return isRole(role) ? role : null;
}

type Access = { ok: true; role: TripRole } | Refusal;

async function access(uid: string, tripId: string, action: TripAction): Promise<Access> {
  const role = await roleOn(uid, tripId);
  if (!role) return NOT_FOUND;
  if (!can(role, action)) {
    const what: Record<TripAction, string> = {
      view: "open this trip",
      rate: "rate places on this trip",
      edit: "change this trip",
      manage: "do that; only the trip's owner can",
    };
    return refuse("FORBIDDEN", `You can't ${what[action]}.`);
  }
  return { ok: true, role };
}

async function touch(tripId: string, now: Date): Promise<void> {
  const { error } = await db().from("trips").update({ updated_at: now.toISOString() }).eq("id", tripId);
  if (error) failed("touch", error);
}

// ---------------------------------------------------------------------------------------------
// Trips

export type TripOutcome = { ok: true; trip: TripSummary } | Refusal;

/** Start a trip. The caller becomes its owner and only member. */
export async function createTrip(
  uid: string,
  input: Record<string, unknown>,
  now: Date = new Date()
): Promise<TripOutcome> {
  const fields = checkTripFields(input, { partial: false });
  if (!fields.ok) return refuse(fields.code, fields.message);

  const client = db();
  const owned = await client.from("trips").select("id", { count: "exact", head: true }).eq("owner_uid", uid);
  if (owned.error) failed("count", owned.error);
  // A soft limit: two trips started at the same instant can pass it together. It stops runaway
  // scripts, which the route's rate limit also does.
  if ((owned.count ?? 0) >= MAX_TRIPS_PER_ACCOUNT) {
    return refuse("TRIP_LIMIT", `You can have up to ${MAX_TRIPS_PER_ACCOUNT} trips. Delete one you no longer need.`);
  }

  const at = now.toISOString();
  const id = randomUUID();
  const inserted = await client
    .from("trips")
    .insert({ id, owner_uid: uid, created_at: at, updated_at: at, ...fieldColumns(fields.value) })
    .select()
    .single();
  if (inserted.error) failed("create", inserted.error);

  const member = await client.from("trip_members").insert({ trip_id: id, uid, role: "owner", joined_at: at });
  if (member.error) {
    // Without its owner the trip would be unreachable: take it back out.
    await client.from("trips").delete().eq("id", id);
    failed("create_owner", member.error);
  }
  return { ok: true, trip: toSummary(inserted.data as TripRow, "owner") };
}

/** Every trip the caller is a member of, most recently changed first. */
export async function listTrips(uid: string): Promise<TripSummary[]> {
  const client = db();
  const members = await client
    .from("trip_members")
    .select("trip_id, role")
    .eq("uid", uid)
    .order("joined_at", { ascending: false })
    .limit(MAX_TRIPS_PER_ACCOUNT * 4);
  if (members.error) failed("list_members", members.error);
  const roles = new Map<string, TripRole>();
  for (const row of (members.data ?? []) as Array<{ trip_id: string; role: unknown }>) {
    if (isRole(row.role)) roles.set(row.trip_id, row.role);
  }
  if (roles.size === 0) return [];

  const trips = await client
    .from("trips")
    .select("*")
    .in("id", [...roles.keys()])
    .order("updated_at", { ascending: false });
  if (trips.error) failed("list", trips.error);
  return ((trips.data ?? []) as TripRow[]).map((row) => toSummary(row, roles.get(row.id) as TripRole));
}

/** A trip with its videos, places and the caller's ratings; null unless the caller is a member. */
export async function getTrip(uid: string, tripId: string): Promise<TripDetail | null> {
  const role = await roleOn(uid, tripId);
  if (!role) return null;
  const client = db();
  const [trip, sources, places, ratings] = await Promise.all([
    client.from("trips").select("*").eq("id", tripId).maybeSingle(),
    client.from("trip_sources").select("*").eq("trip_id", tripId).order("created_at"),
    client.from("trip_places").select("*").eq("trip_id", tripId).order("created_at"),
    client.from("place_ratings").select("place_id, rating").eq("trip_id", tripId).eq("uid", uid),
  ]);
  for (const res of [trip, sources, places, ratings]) if (res.error) failed("get", res.error);
  if (!trip.data) return null;

  const sourceRows = (sources.data ?? []) as SourceRow[];
  const live = new Set(sourceRows.map((s) => s.id));
  const myRatings: Record<string, PlaceRating> = {};
  for (const row of (ratings.data ?? []) as Array<{ place_id: string; rating: unknown }>) {
    if (isRating(row.rating)) myRatings[row.place_id] = row.rating;
  }
  return {
    ...toSummary(trip.data as TripRow, role),
    sources: sourceRows.map(toSource),
    places: ((places.data ?? []) as PlaceRow[]).map((p) => toPlace(p, live)),
    myRatings,
  };
}

/** Change a trip's details (name, destination, dates, pace). Owners and editors. */
export async function updateTrip(
  uid: string,
  tripId: string,
  patch: Record<string, unknown>,
  now: Date = new Date()
): Promise<TripOutcome> {
  const allowed = await access(uid, tripId, "edit");
  if (!allowed.ok) return allowed;
  const fields = checkTripFields(patch, { partial: true });
  if (!fields.ok) return refuse(fields.code, fields.message);
  const columns = fieldColumns(fields.value);
  if (Object.keys(columns).length === 0) return refuse("BAD_REQUEST", "Send the trip details to change.");

  const updated = await db()
    .from("trips")
    .update({ ...columns, updated_at: now.toISOString() })
    .eq("id", tripId)
    .select()
    .maybeSingle();
  if (updated.error) failed("update", updated.error);
  if (!updated.data) return NOT_FOUND;
  return { ok: true, trip: toSummary(updated.data as TripRow, allowed.role) };
}

/** Delete a trip and everything in it. Owner only. */
export async function deleteTrip(uid: string, tripId: string): Promise<{ ok: true } | Refusal> {
  const allowed = await access(uid, tripId, "manage");
  if (!allowed.ok) return allowed;
  const { error } = await db().from("trips").delete().eq("id", tripId);
  if (error) failed("delete", error);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Videos

export type AddSourcesOutcome =
  | {
      ok: true;
      /** Newly added, queued for processing. */
      added: TripSource[];
      /** Already on the trip, but failed or stalled: queued again. */
      retried: TripSource[];
      /** Links to videos the trip already has. */
      alreadyAdded: string[];
      /** Links repeated within this batch. */
      repeated: string[];
      /** What wasn't a supported video link. */
      invalid: string[];
    }
  | Refusal;

/** An import still unfinished after this long has lost its runner; adding the link again restarts it. */
export const STALLED_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Add a batch of video links to a trip. Each video is added once per trip however it was pasted,
 * even when two batches race (the database's unique key decides). Adding a video whose import failed
 * queues it again. Owners and editors.
 */
export async function addSources(
  uid: string,
  tripId: string,
  input: unknown,
  now: Date = new Date()
): Promise<AddSourcesOutcome> {
  const allowed = await access(uid, tripId, "edit");
  if (!allowed.ok) return allowed;
  const checked = checkLinks(input);
  if (!checked.ok) return refuse(checked.code, checked.message);

  const client = db();
  const existing = await client
    .from("trip_sources")
    .select("id, video_key, status, updated_at")
    .eq("trip_id", tripId);
  if (existing.error) failed("sources_existing", existing.error);
  type Existing = Pick<SourceRow, "id" | "video_key" | "status"> & { updated_at: string };
  const have = new Map(((existing.data ?? []) as Existing[]).map((r) => [r.video_key, r]));
  const fresh = checked.links.filter((link) => !have.has(link.videoKey));

  if (have.size + fresh.length > MAX_SOURCES_PER_TRIP) {
    const room = Math.max(0, MAX_SOURCES_PER_TRIP - have.size);
    return refuse(
      "SOURCE_LIMIT",
      room === 0
        ? `This trip already has ${MAX_SOURCES_PER_TRIP} videos, the most a trip can hold.`
        : `This trip can take ${room} more video${room === 1 ? "" : "s"}. Add fewer links.`
    );
  }

  const retried: TripSource[] = [];
  const alreadyAdded: string[] = [];
  for (const link of checked.links) {
    const row = have.get(link.videoKey);
    if (!row) continue;
    const stalled = row.status !== "done" && now.getTime() - Date.parse(row.updated_at) > STALLED_AFTER_MS;
    const again = row.status === "failed" || stalled ? await requeue(tripId, row, now) : null;
    if (again) retried.push(again);
    else alreadyAdded.push(link.url);
  }

  let added: TripSource[] = [];
  if (fresh.length > 0) {
    const at = now.toISOString();
    const inserted = await client
      .from("trip_sources")
      .upsert(
        fresh.map((link) => ({
          trip_id: tripId,
          added_by: uid,
          url: link.url,
          video_key: link.videoKey,
          platform: link.platform,
          status: "queued",
          created_at: at,
          updated_at: at,
        })),
        { onConflict: "trip_id,video_key", ignoreDuplicates: true }
      )
      .select();
    if (inserted.error) failed("sources_add", inserted.error);
    added = ((inserted.data ?? []) as SourceRow[]).map(toSource);
    // A video another batch added meanwhile was skipped by the database: report it as already there.
    const addedKeys = new Set(((inserted.data ?? []) as SourceRow[]).map((r) => r.video_key));
    for (const link of fresh) if (!addedKeys.has(link.videoKey)) alreadyAdded.push(link.url);
  }
  if (added.length + retried.length > 0) await touch(tripId, now);
  return { ok: true, added, retried, alreadyAdded, repeated: checked.repeated, invalid: checked.invalid };
}

/** Queue a video again, unless another request just did (the row is no longer as it was read). */
async function requeue(
  tripId: string,
  row: { id: string; status: string; updated_at: string },
  now: Date
): Promise<TripSource | null> {
  const { data, error } = await db()
    .from("trip_sources")
    .update({ status: "queued", error_code: null, updated_at: now.toISOString() })
    .eq("id", row.id)
    .eq("trip_id", tripId)
    .eq("status", row.status)
    .eq("updated_at", row.updated_at)
    .select();
  if (error) failed("sources_requeue", error);
  const updated = (data ?? []) as SourceRow[];
  return updated.length > 0 ? toSource(updated[0]) : null;
}

/**
 * Take a video off the trip, and with it the places no other video of the trip mentions (their votes
 * go too). A place another video is being merged into at this moment stays. Owners and editors.
 */
export async function removeSource(
  uid: string,
  tripId: string,
  sourceId: string,
  now: Date = new Date()
): Promise<{ ok: true; places: number } | Refusal> {
  const allowed = await access(uid, tripId, "edit");
  if (!allowed.ok) return allowed;
  const gone = refuse("NOT_FOUND", "That video isn't on this trip.");
  if (!UUID.test(sourceId)) return gone;

  // The video first: an import still running then finds it gone and adds nothing more.
  const client = db();
  const removed = await client.from("trip_sources").delete().eq("id", sourceId).eq("trip_id", tripId).select("id");
  if (removed.error) failed("source_remove", removed.error);
  if ((removed.data ?? []).length === 0) return gone;

  const [left, rows] = await Promise.all([
    client.from("trip_sources").select("id").eq("trip_id", tripId),
    client.from("trip_places").select("id, source_ids, updated_at").eq("trip_id", tripId),
  ]);
  if (left.error) failed("source_remove_left", left.error);
  if (rows.error) failed("source_remove_places", rows.error);
  const live = new Set(((left.data ?? []) as Array<{ id: string }>).map((row) => row.id));
  const orphans = ((rows.data ?? []) as Array<{ id: string; source_ids: string[]; updated_at: string }>).filter(
    (row) => row.source_ids.includes(sourceId) && !row.source_ids.some((id) => live.has(id))
  );
  const results = await Promise.all(
    orphans.map((row) =>
      client.from("trip_places").delete().eq("id", row.id).eq("trip_id", tripId).eq("updated_at", row.updated_at).select("id")
    )
  );
  let places = 0;
  for (const { data, error } of results) {
    if (error) failed("source_remove_place", error);
    places += (data ?? []).length;
  }
  await touch(tripId, now);
  return { ok: true, places };
}

/** Take one place off the trip, with its votes. Owners and editors. */
export async function removePlace(
  uid: string,
  tripId: string,
  placeId: string,
  now: Date = new Date()
): Promise<{ ok: true } | Refusal> {
  const allowed = await access(uid, tripId, "edit");
  if (!allowed.ok) return allowed;
  const gone = refuse("NOT_FOUND", "That place isn't on this trip.");
  if (!UUID.test(placeId)) return gone;
  const { data, error } = await db().from("trip_places").delete().eq("id", placeId).eq("trip_id", tripId).select("id");
  if (error) failed("place_remove", error);
  if ((data ?? []).length === 0) return gone;
  await touch(tripId, now);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Importing videos (for the background runner, which acts for nobody: no route may call these with
// ids from a request)

/** A video waiting to be imported, or null when it (or its trip) was deleted. */
export async function loadImport(
  tripId: string,
  sourceId: string
): Promise<Pick<TripSource, "url" | "platform" | "status"> | null> {
  if (!UUID.test(tripId) || !UUID.test(sourceId)) return null;
  const { data, error } = await db()
    .from("trip_sources")
    .select("url, platform, status")
    .eq("id", sourceId)
    .eq("trip_id", tripId)
    .maybeSingle();
  if (error) failed("import_load", error);
  return (data as Pick<TripSource, "url" | "platform" | "status"> | null) ?? null;
}

export type ImportStatus =
  | { status: "queued" }
  | { status: "processing"; runId: string }
  | { status: "failed"; errorCode: string };

/** Record where a video's import stands. False when it is already finished, or was deleted. */
export async function setImportStatus(
  tripId: string,
  sourceId: string,
  next: ImportStatus,
  now: Date = new Date()
): Promise<boolean> {
  const { data, error } = await db()
    .from("trip_sources")
    .update({
      status: next.status,
      error_code: next.status === "failed" ? next.errorCode : null,
      updated_at: now.toISOString(),
      ...(next.status === "processing" ? { run_id: next.runId } : {}),
    })
    .eq("id", sourceId)
    .eq("trip_id", tripId)
    .in("status", ["queued", "processing"])
    .select("id");
  if (error) failed("import_status", error);
  return (data ?? []).length > 0;
}

// ---------------------------------------------------------------------------------------------
// Places from videos (for the background runner, which acts for nobody)

type MergeRow = PlaceRow & { updated_at: string };

/** Fresh reads before giving up when other videos of the trip keep finishing at the same moment. */
const MERGE_ATTEMPTS = 10;
/**
 * Wait a random moment before reading again, longer each time. Videos of one trip often name the
 * same places, and without this they keep overtaking each other. Giving up is expensive: the whole
 * video would be processed again.
 */
const mergeBackoff = (attempt: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.random() * 40 * attempt));

function toMergeState(row: MergeRow): TripPlaceState {
  return {
    id: row.id,
    name: row.name,
    googlePlaceId: row.google_place_id ?? null,
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    details: row.details ?? {},
    sourceIds: row.source_ids ?? [],
  };
}

function placeColumns(values: PlaceValues): Record<string, unknown> {
  return {
    name: values.name,
    google_place_id: values.googlePlaceId,
    lat: values.lat,
    lng: values.lng,
    details: values.details,
    source_ids: values.sourceIds,
  };
}

export type SavePlacesOutcome =
  | {
      ok: true;
      /** Places new to the trip. */
      added: number;
      /** Places the trip already had that this video also mentions (now "seen in" one more). */
      merged: number;
      /** How many of the trip's places the video mentions. */
      placesInVideo: number;
    }
  | Refusal;

/** A row's next `updated_at`: always later than the one read, even when two writes share a millisecond. */
function nextVersion(read: string, now: Date): string {
  return new Date(Math.max(now.getTime(), Date.parse(read) + 1)).toISOString();
}

/**
 * Merge the places one video found into its trip (lib/trips/merge.ts) and mark the video done.
 *
 * For the background runner, not for a person: there is no caller and no access check, so no route
 * may call it with ids from a request. Safe to repeat: a retried step changes nothing the first try
 * already saved.
 *
 * Two videos of one trip can finish together. Each change to a place only applies if the place's
 * `updated_at` is still what this run read, and a new place whose Google id another run has just
 * added fails the unique key; either way this run reads the places again and plans afresh.
 */
export async function savePlacesFromSource(
  tripId: string,
  sourceId: string,
  found: FoundPlace[],
  now: Date = new Date()
): Promise<SavePlacesOutcome> {
  const gone = refuse("NOT_FOUND", "That video isn't on this trip.");
  if (!UUID.test(tripId) || !UUID.test(sourceId)) return gone;
  const client = db();
  const source = await client.from("trip_sources").select("id").eq("id", sourceId).eq("trip_id", tripId).maybeSingle();
  if (source.error) failed("merge_source", source.error);
  // The video (or the whole trip) was deleted while it was processing.
  if (!source.data) return gone;

  const at = now.toISOString();
  for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
    if (attempt > 0) await mergeBackoff(attempt);
    const rows = await client
      .from("trip_places")
      .select("id, name, google_place_id, lat, lng, details, source_ids, updated_at")
      .eq("trip_id", tripId);
    if (rows.error) failed("merge_read", rows.error);
    const current = (rows.data ?? []) as MergeRow[];
    const version = new Map(current.map((row) => [row.id, row.updated_at]));
    const plan = planMerge(current.map(toMergeState), found, sourceId);

    let raced = false;
    for (const { id, values } of plan.updates) {
      const res = await client
        .from("trip_places")
        .update({ ...placeColumns(values), updated_at: nextVersion(version.get(id) as string, now) })
        .eq("id", id)
        .eq("trip_id", tripId)
        .eq("updated_at", version.get(id) as string)
        .select("id");
      if (res.error) failed("merge_update", res.error);
      if ((res.data ?? []).length === 0) {
        raced = true;
        break;
      }
    }
    if (raced) continue;

    if (plan.inserts.length > 0) {
      const res = await client
        .from("trip_places")
        .insert(plan.inserts.map((values) => ({ trip_id: tripId, ...placeColumns(values), created_at: at, updated_at: at })));
      if (res.error?.code === "23505") continue;
      if (res.error) failed("merge_insert", res.error);
    }

    const done = await client
      .from("trip_sources")
      .update({ status: "done", error_code: null, places_found: plan.placesInVideo, updated_at: at })
      .eq("id", sourceId)
      .eq("trip_id", tripId);
    if (done.error) failed("merge_done", done.error);
    if (plan.inserts.length + plan.updates.length > 0) await touch(tripId, now);
    return { ok: true, added: plan.inserts.length, merged: plan.placesInVideo - plan.inserts.length, placesInVideo: plan.placesInVideo };
  }
  failed("merge", { code: "CONFLICT" });
}

// ---------------------------------------------------------------------------------------------
// Ratings

/** Rate a place on a trip (want / maybe / skip), or clear the rating with null. Owners and editors. */
export async function setRating(
  uid: string,
  tripId: string,
  placeId: string,
  rating: unknown,
  now: Date = new Date()
): Promise<{ ok: true; rating: PlaceRating | null } | Refusal> {
  const allowed = await access(uid, tripId, "rate");
  if (!allowed.ok) return allowed;
  if (rating !== null && !isRating(rating)) {
    return refuse("BAD_REQUEST", "Rate a place want, maybe or skip.");
  }
  const notOnTrip = refuse("NOT_FOUND", "That place isn't on this trip.");
  if (!UUID.test(placeId)) return notOnTrip;

  const client = db();
  if (rating === null) {
    const { error } = await client
      .from("place_ratings")
      .delete()
      .eq("trip_id", tripId)
      .eq("place_id", placeId)
      .eq("uid", uid);
    if (error) failed("rating_clear", error);
    return { ok: true, rating: null };
  }

  const { error } = await client
    .from("place_ratings")
    .upsert(
      { trip_id: tripId, place_id: placeId, uid, rating, updated_at: now.toISOString() },
      { onConflict: "place_id,uid" }
    );
  // The foreign key refuses a place from another trip (or one deleted meanwhile).
  if (error?.code === "23503") return notOnTrip;
  if (error) failed("rating_set", error);
  return { ok: true, rating };
}

// ---------------------------------------------------------------------------------------------
// People

export type TripPeople = {
  members: Array<{ uid: string; role: TripRole }>;
  ratings: Array<{ placeId: string; uid: string; rating: PlaceRating }>;
};

/** Rows PostgREST returns at most for one request (its default). */
const PAGE = 1000;

/** Who is on a trip, longest first, and every member's ratings; null unless the caller is a member. */
export async function getTripPeople(uid: string, tripId: string): Promise<TripPeople | null> {
  if (!(await roleOn(uid, tripId))) return null;
  const [members, ratings] = await Promise.all([membersOf(tripId), allRatings(tripId)]);
  return { members, ratings };
}

async function membersOf(tripId: string): Promise<TripPeople["members"]> {
  const { data, error } = await db()
    .from("trip_members")
    .select("uid, role")
    .eq("trip_id", tripId)
    .order("joined_at")
    .order("uid");
  if (error) failed("members", error);
  return ((data ?? []) as Array<{ uid: string; role: unknown }>).flatMap(({ uid, role }) =>
    isRole(role) ? [{ uid, role }] : []
  );
}

/** Twenty people and a long list pass one request's row limit, so read in pages. */
async function allRatings(tripId: string): Promise<TripPeople["ratings"]> {
  const all: TripPeople["ratings"] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db()
      .from("place_ratings")
      .select("place_id, uid, rating")
      .eq("trip_id", tripId)
      .order("place_id")
      .order("uid")
      .range(from, from + PAGE - 1);
    if (error) failed("ratings", error);
    const rows = (data ?? []) as Array<{ place_id: string; uid: string; rating: unknown }>;
    for (const row of rows) {
      if (isRating(row.rating)) all.push({ placeId: row.place_id, uid: row.uid, rating: row.rating });
    }
    if (rows.length < PAGE) return all;
  }
}

export type InviteOutcome = { ok: true; token: string | null } | Refusal;

async function inviteToken(tripId: string): Promise<string | null> {
  const { data, error } = await db().from("trip_invites").select("token").eq("trip_id", tripId).maybeSingle();
  if (error) failed("invite_read", error);
  const token = (data as { token?: unknown } | null)?.token;
  return isInviteToken(token) ? token : null;
}

/** The trip's invite link, or null when it has none. Owner only: whoever holds the link can join. */
export async function getInvite(uid: string, tripId: string): Promise<InviteOutcome> {
  const allowed = await access(uid, tripId, "manage");
  return allowed.ok ? { ok: true, token: await inviteToken(tripId) } : allowed;
}

/** Turn the invite link on. A trip that already has one keeps it. Owner only. */
export async function createInvite(uid: string, tripId: string, now: Date = new Date()): Promise<InviteOutcome> {
  const allowed = await access(uid, tripId, "manage");
  if (!allowed.ok) return allowed;
  const { error } = await db()
    .from("trip_invites")
    .upsert(
      { trip_id: tripId, token: randomBytes(16).toString("base64url"), created_at: now.toISOString() },
      { onConflict: "trip_id", ignoreDuplicates: true }
    );
  if (error) failed("invite_create", error);
  return { ok: true, token: await inviteToken(tripId) };
}

/** Turn the invite link off for good: a new link gets a new token. People already on the trip stay. Owner only. */
export async function deleteInvite(uid: string, tripId: string): Promise<{ ok: true } | Refusal> {
  const allowed = await access(uid, tripId, "manage");
  if (!allowed.ok) return allowed;
  const { error } = await db().from("trip_invites").delete().eq("trip_id", tripId);
  if (error) failed("invite_delete", error);
  return { ok: true };
}

/** The trip an invite link leads to. A link that was turned off is the same as one that never existed. */
async function invitedTrip(token: string): Promise<string | null> {
  if (!isInviteToken(token)) return null;
  const { data, error } = await db().from("trip_invites").select("trip_id").eq("token", token).maybeSingle();
  if (error) failed("invite_find", error);
  return (data as { trip_id: string } | null)?.trip_id ?? null;
}

async function countMembers(tripId: string): Promise<number> {
  const { count, error } = await db()
    .from("trip_members")
    .select("uid", { count: "exact", head: true })
    .eq("trip_id", tripId);
  if (error) failed("members_count", error);
  return count ?? 0;
}

/** What anyone holding an invite link may see before joining: the trip's name and size, nothing in it. */
export async function previewInvite(token: string): Promise<InvitePreview | null> {
  const tripId = await invitedTrip(token);
  if (!tripId) return null;
  const [trip, members] = await Promise.all([
    db().from("trips").select("name, destination").eq("id", tripId).maybeSingle(),
    countMembers(tripId),
  ]);
  if (trip.error) failed("invite_trip", trip.error);
  const row = trip.data as { name: string; destination: string | null } | null;
  return row ? { name: row.name, destination: row.destination ?? null, members } : null;
}

export type JoinOutcome = { ok: true; tripId: string; joined: boolean } | Refusal;

/**
 * Join the trip an invite link leads to, as an editor: friends add videos and vote like the owner.
 * Someone already on the trip keeps the role they have.
 */
export async function joinTrip(uid: string, token: string, now: Date = new Date()): Promise<JoinOutcome> {
  const tripId = await invitedTrip(token);
  if (!tripId) {
    return refuse("INVITE_NOT_FOUND", "This invite link isn't working. Ask the person who sent it for a new one.");
  }
  if (await roleOn(uid, tripId)) return { ok: true, tripId, joined: false };
  // A soft limit, like the trips one: two people joining at the same instant can pass it together.
  if ((await countMembers(tripId)) >= MAX_MEMBERS_PER_TRIP) {
    return refuse("TRIP_FULL", `This trip already has ${MAX_MEMBERS_PER_TRIP} people, the most a trip can have.`);
  }
  const { error } = await db()
    .from("trip_members")
    .insert({ trip_id: tripId, uid, role: "editor", joined_at: now.toISOString() });
  // Joined twice at once: they are on the trip, which is what they asked for.
  if (error?.code === "23505") return { ok: true, tripId, joined: false };
  // The trip was deleted meanwhile.
  if (error?.code === "23503") return NOT_FOUND;
  if (error) failed("join", error);
  return { ok: true, tripId, joined: true };
}

/**
 * Take someone off a trip, with their votes; what they added stays. Anyone but the owner may take
 * themselves off, and the owner may take off anyone else. `isTarget` picks the person by uid, so the
 * caller never has to be shown one. Removing someone else also turns the invite link off, first, or
 * they could walk straight back in.
 */
export async function removeMember(
  uid: string,
  tripId: string,
  isTarget: (memberUid: string) => boolean
): Promise<{ ok: true } | Refusal> {
  const role = await roleOn(uid, tripId);
  if (!role) return NOT_FOUND;
  const self = isTarget(uid);
  if (self && role === "owner") {
    return refuse("BAD_REQUEST", "You own this trip, so you can't leave it. You can delete it instead.");
  }
  if (!self) {
    const allowed = await access(uid, tripId, "manage");
    if (!allowed.ok) return allowed;
  }
  const target = self ? uid : (await membersOf(tripId)).find((m) => isTarget(m.uid))?.uid;
  if (!target) return refuse("NOT_FOUND", "That person isn't on this trip.");

  if (!self) {
    const off = await db().from("trip_invites").delete().eq("trip_id", tripId);
    if (off.error) failed("member_invite", off.error);
  }
  const { error } = await db().from("trip_members").delete().eq("trip_id", tripId).eq("uid", target);
  if (error) failed("member_remove", error);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The account's data (export and deletion)

/** Every trip the person is a member of, in full, for the account export. */
export async function exportAccountTrips(uid: string): Promise<TripDetail[]> {
  if (!tripsConfigured()) return [];
  const probe = await db().from("trip_members").select("trip_id").eq("uid", uid).limit(1);
  if (isMissingTable(probe.error)) return [];
  if (probe.error) failed("export_probe", probe.error);
  const trips = await listTrips(uid);
  const details = await Promise.all(trips.map((t) => getTrip(uid, t.id)));
  return details.filter((d): d is TripDetail => d !== null);
}

/**
 * Delete the person's trips data: the trips they own (with everything in them), their memberships
 * of other trips (with their ratings there), and their uid on what they added to those trips.
 * Idempotent. Throws on a database failure, so account deletion stops and can be repeated rather
 * than leave data behind.
 */
export async function deleteAccountTrips(uid: string): Promise<void> {
  if (!tripsConfigured()) return;
  const client = db();
  const owned = await client.from("trips").delete().eq("owner_uid", uid);
  // Before the trips migration is applied there is nothing to delete.
  if (isMissingTable(owned.error)) return;
  if (owned.error) failed("account_delete_owned", owned.error);

  const memberships = await client.from("trip_members").delete().eq("uid", uid);
  if (memberships.error) failed("account_delete_memberships", memberships.error);

  const authored: Array<[string, string]> = [
    ["trip_sources", "added_by"],
    ["trip_places", "suggested_by"],
    ["trip_itineraries", "created_by"],
  ];
  for (const [table, column] of authored) {
    const { error } = await client.from(table).update({ [column]: null }).eq(column, uid);
    if (error) failed(`account_clear_${table}`, error);
  }
}
