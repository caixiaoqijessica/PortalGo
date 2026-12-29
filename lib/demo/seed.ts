/**
 * Synthetic data for demo mode. EVERYTHING here is invented: no real users, videos, venues or prices.
 *
 * It is generated, not hand-written, so it has the statistical shape of a small real product (a
 * weekly rhythm, a mix of platforms, ~10 % failures, repeat users, experiment arms, feedback that
 * has been partly triaged) and so the admin console has something true to say on every page. It is
 * deterministic for a given seed, which is what lets tests assert on it.
 *
 * The story the data tells, on purpose:
 *  - the product is healthy and growing, with a believable level of failures;
 *  - two experiments are running; the email-gate one looks promising, the cheaper-model one is a
 *    trade-off (faster, slightly more "no places found");
 *  - the decision gates say "not yet" for accounts and payments, but one payments signal is met;
 *  - `buildIncident` adds a Google geocoding outage to replay live.
 *
 * Pure: takes the clock as an argument and touches no store. `loadDemoData` does the loading.
 */
import { createHash } from "node:crypto";
import { assignAll } from "../experiments/assign";
import type { ExperimentConfig } from "../experiments/config";
import { dayKey } from "../guardrails/limits";
import type { Doc, MemoryFirestore } from "./memory-firestore";
import type { MemorySupabase, Row } from "./memory-supabase";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HISTORY_DAYS = 14;

// ---------------------------------------------------------------------------
// A small deterministic random source
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rng {
  private readonly next: () => number;
  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  float(): number {
    return this.next();
  }
  between(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  int(min: number, max: number): number {
    return Math.floor(this.between(min, max + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
  weighted<T>(entries: ReadonlyArray<readonly [T, number]>): T {
    const total = entries.reduce((sum, [, w]) => sum + w, 0);
    let roll = this.next() * total;
    for (const [value, weight] of entries) {
      roll -= weight;
      if (roll < 0) return value;
    }
    return entries[entries.length - 1][0];
  }
  /** Fisher-Yates, in place. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }
  uuid(): string {
    const hex = (n: number) =>
      Array.from({ length: n }, () => Math.floor(this.next() * 16).toString(16)).join("");
    return `${hex(8)}-${hex(4)}-4${hex(3)}-${this.pick(["8", "9", "a", "b"])}${hex(3)}-${hex(12)}`;
  }
}

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type DemoData = {
  runs: Row[];
  feedback: Row[];
  backlog: Row[];
  costRates: Row[];
  /** Firestore documents as [path, document]. */
  docs: Array<[string, Doc]>;
};

type Platform = "tiktok" | "instagram" | "youtube";
type Stage = "caption" | "vision" | "extract" | "geocode" | "enrich" | "finalize";
type Issue = { stage: Stage; code: string; count: number; message?: string };

// ---------------------------------------------------------------------------
// The experiment story
// ---------------------------------------------------------------------------

/** When each experiment started and moved, relative to "now". */
function experimentHistory(now: number) {
  return {
    emailGateStart: now - 6 * DAY,
    emailGateRamp: now - 4 * DAY,
    modelStart: now - 3 * DAY,
  };
}

function configAt(t: number, now: number): ExperimentConfig {
  const h = experimentHistory(now);
  const config: ExperimentConfig = {};
  if (t >= h.emailGateStart) {
    config.email_gate = { treatmentPercent: t >= h.emailGateRamp ? 20 : 10, params: {} };
  }
  if (t >= h.modelStart) {
    config.extraction_model = { treatmentPercent: 10, params: { model: "glm-4-air" } };
  }
  return config;
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

const PLATFORMS: ReadonlyArray<readonly [Platform, number]> = [
  ["tiktok", 55],
  ["instagram", 25],
  ["youtube", 20],
];

const FATAL_CODES: ReadonlyArray<readonly [{ code: string; stage: Stage; message: string }, number]> = [
  [{ code: "NO_PLACES_FOUND", stage: "extract", message: "3 candidate(s) from the model, 0 kept after hallucination filter" }, 40],
  [{ code: "INSUFFICIENT_SOURCE_TEXT", stage: "extract", message: "platform=tiktok, source text 12 chars" }, 20],
  [{ code: "PLATFORM_PARSE_FAILED", stage: "caption", message: "caption page format was not recognised" }, 12],
  [{ code: "LLM_REQUEST_FAILED", stage: "extract", message: "model provider returned HTTP 503 after 2 attempts" }, 10],
  [{ code: "LLM_BAD_JSON", stage: "extract", message: "unparseable model output" }, 8],
  [{ code: "DEADLINE_EXCEEDED", stage: "extract", message: "not enough time left to extract places" }, 5],
  [{ code: "INTERNAL_ERROR", stage: "finalize", message: "unexpected error while saving the list" }, 5],
];

const DEGRADE_ISSUES: ReadonlyArray<readonly [Issue, number]> = [
  [{ stage: "geocode", code: "GEOCODE_NO_RESULT", count: 1 }, 30],
  [{ stage: "enrich", code: "HIGHLIGHT_FAILED", count: 1 }, 24],
  [{ stage: "enrich", code: "PLACES_ENRICH_FAILED", count: 1, message: "HTTP 429: quota exceeded for this minute" }, 18],
  [{ stage: "vision", code: "VIDEO_DOWNLOAD_FAILED", count: 1, message: "yt-dlp exited with an error" }, 16],
  [{ stage: "vision", code: "VISION_FAILED", count: 1 }, 12],
];

/**
 * Who makes each visit. The "repeat use" decision gate depends on how many people come back, so this
 * is a fixed pattern, NOT coin flips: with random draws the share swung by several points between
 * runs of the demo, enough to flip a gate and change the story. A golden-ratio sequence spreads
 * "returning" visits evenly, and the regulars are the earliest visitors, who keep coming back.
 */
const REGULARS = 50;
const RETURNING_SHARE = 0.34;
const GOLDEN = 0.6180339887498949;

type RunContext = { counter: number; visitors: number; regulars: string[]; cursor: number };

function newContext(): RunContext {
  return { counter: 0, visitors: 0, regulars: [], cursor: 0 };
}

function pickSubject(ctx: RunContext): { hash: string } {
  const slot = ctx.counter++;
  const returning = ctx.regulars.length >= REGULARS && (slot * GOLDEN) % 1 < RETURNING_SHARE;
  if (returning) {
    const hash = ctx.regulars[ctx.cursor++ % ctx.regulars.length];
    return { hash };
  }
  const hash = sha(`demo-subject-${ctx.visitors++}`);
  if (ctx.regulars.length < REGULARS) ctx.regulars.push(hash);
  return { hash };
}

function stageTimes(rng: Rng, usedVision: boolean, reached: Stage): Partial<Record<Stage, number>> {
  const order: Stage[] = ["caption", "vision", "extract", "geocode", "enrich", "finalize"];
  const draw: Record<Stage, () => number> = {
    caption: () => Math.round(rng.between(1200, 5500)),
    vision: () => (usedVision ? Math.round(rng.between(9000, 32000)) : 0),
    extract: () => Math.round(rng.between(3500, 13000)),
    geocode: () => Math.round(rng.between(1500, 8000)),
    enrich: () => Math.round(rng.between(2500, 11000)),
    finalize: () => Math.round(rng.between(60, 320)),
  };
  const out: Partial<Record<Stage, number>> = {};
  for (const stage of order) {
    const ms = draw[stage]();
    if (ms > 0) out[stage] = ms;
    if (stage === reached) break;
  }
  return out;
}

type RunOptions = {
  at: number;
  now: number;
  platform?: Platform;
  /** Force a degraded live run carrying these issues (used by the incident). */
  forceIssues?: Issue[];
  /**
   * A run that can't trip any alert: completed, and with at most a harmless fallback. Used for the
   * last hour, so the console opens on "all clear" at whatever moment the demo is started instead of
   * depending on the luck of the draw.
   */
  healthy?: boolean;
};

/** Fallbacks that degrade a run but cross no alert threshold (unlike GEOCODE_DENIED or PLACES_ENRICH_FAILED). */
const HARMLESS_ISSUES: ReadonlyArray<readonly [Issue, number]> = [
  [{ stage: "geocode", code: "GEOCODE_NO_RESULT", count: 1 }, 3],
  [{ stage: "enrich", code: "HIGHLIGHT_FAILED", count: 1 }, 2],
];

function makeRun(rng: Rng, ctx: RunContext, options: RunOptions): Row {
  const { at, now } = options;
  const platform = options.platform ?? rng.weighted(PLATFORMS);
  const subject = pickSubject(ctx);
  const assignments = assignAll(configAt(at, now), subject.hash, {
    only: ["extraction_model", "vision_sampling"],
  });
  const gate = assignAll(configAt(at, now), subject.hash, { only: ["email_gate"] });
  const experiments = { ...assignments, ...gate };
  const onNewModel = experiments.extraction_model?.variant === "treatment";

  const base = {
    id: rng.uuid(),
    created_at: new Date(at).toISOString(),
    goal: "places",
    platform,
    email_hash: null,
    subject_hash: subject.hash,
    video_url: `https://www.${platform === "youtube" ? "youtube.com/shorts" : platform === "tiktok" ? "tiktok.com/@demo.creator/video" : "instagram.com/reel"}/demo${rng.int(1000000, 9999999)}`,
    experiments,
    app_version: at > now - 3 * DAY ? "demo-0.9" : "demo-0.8",
  };

  const finish = (row: Row, totalMs: number): Row => ({
    ...row,
    total_ms: totalMs,
    finished_at: new Date(at + totalMs).toISOString(),
  });

  // Refused by a guardrail before any work: a quota or a rate limit, not a failure.
  if (!options.forceIssues && !options.healthy && rng.chance(0.07)) {
    return finish(
      {
        ...base,
        status: "rejected",
        mode: "live",
        failure_stage: null,
        error_code: rng.weighted([["DAILY_QUOTA_EXCEEDED", 6], ["RATE_LIMITED", 4]] as const),
        error_message: null,
        stage_ms: {},
        content_richness: null,
        used_vision: false,
        cache_hit: false,
        itinerary_id: null,
        places_extracted: null,
        places_geocoded: null,
        places_enriched: null,
        api_calls: {},
        issues: [],
      },
      rng.int(6, 40)
    );
  }

  // A visitor trying one of the built-in sample links: free, and not counted as real use.
  if (!options.forceIssues && !options.healthy && rng.chance(0.04)) {
    return finish(
      {
        ...base,
        status: "success",
        mode: "mock",
        failure_stage: null,
        error_code: null,
        error_message: null,
        stage_ms: { caption: 80, finalize: 40 },
        content_richness: null,
        used_vision: false,
        cache_hit: false,
        itinerary_id: null,
        places_extracted: 6,
        places_geocoded: 6,
        places_enriched: 0,
        api_calls: {},
        issues: [],
      },
      rng.int(500, 1400)
    );
  }

  // Served from the result cache: instant and free.
  if (!options.forceIssues && rng.chance(0.13)) {
    const places = rng.int(3, 9);
    return finish(
      {
        ...base,
        status: "success",
        mode: "live",
        failure_stage: null,
        error_code: null,
        error_message: null,
        stage_ms: { finalize: rng.int(40, 120) },
        content_richness: "rich",
        used_vision: false,
        cache_hit: true,
        itinerary_id: rng.uuid(),
        places_extracted: places,
        places_geocoded: places,
        places_enriched: places,
        api_calls: {},
        issues: [],
      },
      rng.int(250, 900)
    );
  }

  const usedVision = rng.chance(0.3);
  const richness = usedVision ? "minimal" : rng.weighted([["rich", 70], ["medium", 30]] as const);

  // Does the run fail outright? The cheaper model is faster but gives up on a few more videos.
  const failChance = options.forceIssues || options.healthy ? 0 : onNewModel ? 0.1 : 0.085;
  // Scripted runs (the incident, the healthy hour) must never fail at random.
  const scripted = Boolean(options.healthy || options.forceIssues);
  const platformParseTrouble = !scripted && platform === "instagram" && rng.chance(0.035);

  if (platformParseTrouble || rng.chance(failChance)) {
    const fatal = platformParseTrouble
      ? FATAL_CODES[2][0]
      : rng.weighted(
          FATAL_CODES.map(([entry, w]) => [entry, onNewModel && entry.code === "NO_PLACES_FOUND" ? w * 1.7 : w] as const)
        );
    const stageMs = stageTimes(rng, usedVision, fatal.stage);
    const totalMs = Object.values(stageMs).reduce((a, b) => a + (b ?? 0), 0) + rng.int(200, 900);
    return finish(
      {
        ...base,
        status: "failed",
        mode: "live",
        failure_stage: fatal.stage,
        error_code: fatal.code,
        error_message: fatal.message,
        stage_ms: stageMs,
        content_richness: richness,
        used_vision: usedVision,
        cache_hit: false,
        itinerary_id: null,
        places_extracted: fatal.code === "NO_PLACES_FOUND" ? 0 : null,
        places_geocoded: null,
        places_enriched: null,
        api_calls: {
          zhipu_chat: fatal.stage === "caption" ? 0 : 1,
          ...(usedVision ? { zhipu_vision: 1, vision_frames: rng.int(8, 20) } : {}),
          compute_seconds: Math.round(totalMs / 1000),
        },
        issues: [{ stage: fatal.stage, code: fatal.code, count: 1 }],
      },
      totalMs
    );
  }

  // A completed run: clean, or degraded because a fallback was used.
  const places = rng.int(3, 10);
  const issues: Issue[] = options.forceIssues
    ? options.forceIssues.map((i) => ({ ...i }))
    : rng.chance(0.12)
      ? [{ ...rng.weighted(options.healthy ? HARMLESS_ISSUES : DEGRADE_ISSUES) }]
      : rng.chance(0.06)
        ? [{ stage: "enrich" as Stage, code: "UPSTREAM_RETRIED", count: 1 }]
        : [];
  const degraded = issues.some((i) => i.code !== "UPSTREAM_RETRIED");
  const geocoded = Math.max(1, places - (issues.some((i) => i.code === "GEOCODE_NO_RESULT") ? rng.int(1, 2) : 0));
  const stageMs = stageTimes(rng, usedVision, "finalize");
  if (onNewModel && stageMs.extract) stageMs.extract = Math.round(stageMs.extract * 0.78);
  const totalMs = Object.values(stageMs).reduce((a, b) => a + (b ?? 0), 0) + rng.int(300, 1500);

  return finish(
    {
      ...base,
      status: degraded ? "degraded" : "success",
      mode: "live",
      failure_stage: null,
      error_code: null,
      error_message: null,
      stage_ms: stageMs,
      content_richness: richness,
      used_vision: usedVision,
      cache_hit: false,
      itinerary_id: rng.uuid(),
      places_extracted: places,
      places_geocoded: geocoded,
      places_enriched: Math.max(0, geocoded - (issues.some((i) => i.code === "PLACES_ENRICH_FAILED") ? 2 : 0)),
      api_calls: {
        zhipu_chat: onNewModel ? 2 : 3,
        ...(usedVision ? { zhipu_vision: rng.int(1, 2), vision_frames: rng.int(8, 20) } : {}),
        google_geocode: places + rng.int(0, 3),
        google_places: geocoded,
        nominatim: issues.some((i) => i.code === "GEOCODE_DENIED") ? rng.int(3, places) : rng.int(0, 1),
        compute_seconds: Math.round(totalMs / 1000),
      },
      issues,
    },
    totalMs
  );
}

/** Runs per day: a slow weekly rhythm on top of steady growth. */
function runsForDay(rng: Rng, daysAgo: number, date: Date): number {
  const growth = 26 + (HISTORY_DAYS - daysAgo) * 2.1;
  const weekend = [0, 5, 6].includes(date.getUTCDay()) ? 1.25 : 1;
  return Math.round(growth * weekend * rng.between(0.85, 1.15));
}

/** Time of day, weighted towards lunch and the evening, when people plan trips. */
function timeOfDay(rng: Rng): number {
  const hour = rng.weighted([
    [8, 2], [9, 3], [10, 4], [11, 5], [12, 8], [13, 8], [14, 5], [15, 4], [16, 4],
    [17, 5], [18, 6], [19, 9], [20, 11], [21, 11], [22, 8], [23, 4],
  ] as const);
  return hour * HOUR + rng.int(0, 59) * MINUTE + rng.int(0, 59) * 1000;
}

// ---------------------------------------------------------------------------
// Feedback, survey, backlog
// ---------------------------------------------------------------------------

const RATING_REASONS = ["wrong_places", "missing_places", "wrong_location", "bad_details", "too_slow", "other"] as const;
const REASON_THEME: Record<string, string> = {
  wrong_places: "accuracy",
  missing_places: "coverage",
  wrong_location: "map-pins",
  bad_details: "place-details",
  too_slow: "speed",
  other: "other",
};
const WRONG_PLACE_REASONS = ["not_a_place", "wrong_location", "closed_or_gone", "duplicate", "other"] as const;

// Fictional venues. No real business is named anywhere in the demo data.
const VENUES = [
  "Blue Door Bar", "Harbour Lane Noodle House", "Sakura Garden Cafe", "The Copper Kettle", "Little Moon Bakery",
  "Lantern Alley Izakaya", "Pine & Pearl Rooftop", "Saltwater Social", "Golden Hour Tea Room", "Paper Crane Books & Coffee",
  "Midnight Mango Dessert Bar", "Old Town Dumpling Co", "Cloud Nine Viewpoint", "Riverside Night Market",
];

const SUGGESTIONS: ReadonlyArray<{ text: string; theme: string }> = [
  { text: "Let me log in so my lists follow me to my phone.", theme: "accounts" },
  { text: "Would love my lists saved under an account instead of a link.", theme: "accounts" },
  { text: "Can I keep all my lists in one place?", theme: "accounts" },
  { text: "Please add Apple Maps export, I don't use Google Maps.", theme: "export" },
  { text: "Export to a spreadsheet would help me plan with friends.", theme: "export" },
  { text: "A lot of creators just SAY the place names. Can it listen to the audio?", theme: "audio" },
  { text: "Group the places by day automatically.", theme: "planning" },
  { text: "Show opening hours right in the list, not only on the detail view.", theme: "place-details" },
  { text: "Works great on TikTok, Instagram carousels seem to fail.", theme: "coverage" },
  { text: "It got slow on a 3 minute video.", theme: "speed" },
  { text: "Would pay a little for unlimited lists.", theme: "pricing" },
  { text: "Dark mode please.", theme: "other" },
];

const BACKLOG: ReadonlyArray<{
  title: string; theme: string; description: string; reach: number; impact: number; confidence: number; effort: number; status: string;
}> = [
  { title: "Read place names from the video's audio", theme: "audio", description: "Many creators only speak the names. Needs speech-to-text and a cost model.", reach: 600, impact: 3, confidence: 0.5, effort: 8, status: "idea" },
  { title: "Show opening hours in the list view", theme: "place-details", description: "Hours exist on the detail view; surface them in the list.", reach: 400, impact: 1, confidence: 0.8, effort: 1, status: "planned" },
  { title: "Faster results for long videos", theme: "speed", description: "Cap frame sampling by duration; see the vision_sampling experiment.", reach: 350, impact: 1, confidence: 1, effort: 3, status: "in_progress" },
  { title: "Export to Apple Maps", theme: "export", description: "Requested several times; needs a format and a test device.", reach: 250, impact: 2, confidence: 0.5, effort: 3, status: "idea" },
  { title: "Save lists to an account", theme: "accounts", description: "Gated: see docs/decisions/0001. Not before the evidence gate passes.", reach: 300, impact: 2, confidence: 0.5, effort: 6, status: "idea" },
  { title: "Group places by day automatically", theme: "planning", description: "Itinerary-style grouping for longer lists.", reach: 200, impact: 1, confidence: 0.8, effort: 2, status: "idea" },
  { title: "Handle Instagram carousels", theme: "coverage", description: "The page format differs; PLATFORM_PARSE_FAILED clusters here.", reach: 180, impact: 2, confidence: 0.8, effort: 2, status: "planned" },
  { title: "Fix map pins that land in the wrong city", theme: "map-pins", description: "Add the destination to the geocoding query.", reach: 80, impact: 1, confidence: 1, effort: 0.5, status: "shipped" },
];

// ---------------------------------------------------------------------------
// The whole data set
// ---------------------------------------------------------------------------

export function buildDemoData(nowDate: Date, seed = 20261202): DemoData {
  const rng = new Rng(seed);
  const now = nowDate.getTime();
  const ctx = newContext();

  // ---- runs -------------------------------------------------------------
  const runs: Row[] = [];
  for (let daysAgo = HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
    const dayStart = Date.UTC(
      new Date(now - daysAgo * DAY).getUTCFullYear(),
      new Date(now - daysAgo * DAY).getUTCMonth(),
      new Date(now - daysAgo * DAY).getUTCDate()
    );
    const count = runsForDay(rng, daysAgo, new Date(dayStart));
    for (let i = 0; i < count; i++) {
      const at = dayStart + timeOfDay(rng);
      if (at >= now - 70 * MINUTE) continue; // the last hour is filled separately, below
      if (at < now - HISTORY_DAYS * DAY) continue;
      runs.push(makeRun(rng, ctx, { at, now }));
    }
  }
  // A quiet, healthy last hour, so the console opens on "all clear" with a real sample behind it.
  for (let i = 0; i < 15; i++) {
    runs.push(makeRun(rng, ctx, { at: now - rng.int(2, 58) * MINUTE, now, healthy: true }));
  }
  runs.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  // ---- feedback ---------------------------------------------------------
  const feedback: Row[] = [];
  const nextFeedback = (run: Row, extra: Row, delayMin: number): Row => ({
    created_at: new Date(Date.parse(String(run.finished_at)) + delayMin * MINUTE).toISOString(),
    itinerary_id: run.itinerary_id ?? null,
    visitor_hash: sha(`visitor-${rng.int(1, 400)}`),
    ...extra,
  });
  const triage = (createdAt: string, theme: string | null): Row => {
    const ageDays = (now - Date.parse(createdAt)) / DAY;
    if (ageDays < 2) return { status: "new", theme: null };
    const status = rng.weighted([["triaged", 5], ["actioned", 3], ["dismissed", 2]] as const);
    return { status, theme };
  };

  for (const run of runs) {
    if (run.mode !== "live" || run.cache_hit || !run.itinerary_id) continue;
    const onNewModel = (run.experiments as Record<string, { variant?: string }>).extraction_model?.variant === "treatment";
    const degraded = run.status === "degraded";

    if (rng.chance(0.3)) {
      const up = rng.chance((degraded ? 0.55 : 0.74) - (onNewModel ? 0.04 : 0));
      const reasons = up ? [] : Array.from(new Set([rng.pick(RATING_REASONS), ...(rng.chance(0.3) ? [rng.pick(RATING_REASONS)] : [])]));
      const row = nextFeedback(run, { type: "rating", rating: up ? "up" : "down", reasons }, rng.int(1, 6));
      feedback.push({ ...row, ...(up ? { status: "actioned" } : triage(String(row.created_at), REASON_THEME[reasons[0]])) });
    }
    if (rng.chance(0.4)) {
      const total = Number(run.places_extracted);
      const removed = rng.chance(0.55) ? 0 : rng.int(1, Math.min(3, total - 1));
      feedback.push(
        nextFeedback(run, { type: "export_outcome", kept_count: total - removed, total_count: total, method: rng.weighted([["copy", 45], ["kml", 35], ["tabs", 20]] as const), status: "actioned" }, rng.int(2, 12))
      );
    }
    if (rng.chance(0.07)) {
      const row = nextFeedback(
        run,
        { type: "wrong_place", place_name: rng.pick(VENUES), reason: rng.pick(WRONG_PLACE_REASONS) },
        rng.int(2, 15)
      );
      feedback.push({ ...row, ...triage(String(row.created_at), "accuracy") });
    }
  }

  const suggestionTimes = [0.5, 1, 2, 3, 3.5, 5, 6, 7, 8, 9, 11, 12];
  SUGGESTIONS.forEach((s, i) => {
    const createdAt = new Date(now - suggestionTimes[i] * DAY).toISOString();
    feedback.push({
      created_at: createdAt,
      type: "suggestion",
      itinerary_id: null,
      visitor_hash: sha(`visitor-s${i}`),
      comment: s.text,
      ...(i < 2 ? { status: "new", theme: null } : triage(createdAt, s.theme)),
      ...(i >= 2 && s.theme === "accounts" ? { status: "triaged", theme: "accounts" } : {}),
    });
  });

  // Survey answers: product-fit and price interest. The COUNTS are exact (then shuffled), because the
  // story needs product-fit just under its threshold and price interest above it; random draws put
  // them on either side of the line depending on the clock.
  const surveyDay = () => new Date(now - rng.between(0.2, 13) * DAY).toISOString();
  const pmfAnswers = rng.shuffle([
    ...Array<string>(19).fill("very"), ...Array<string>(20).fill("somewhat"),
    ...Array<string>(11).fill("not"), ...Array<string>(4).fill("no_longer_use"),
  ]);
  pmfAnswers.forEach((answer, i) => {
    feedback.push({
      created_at: surveyDay(), type: "pmf", visitor_hash: sha(`survey-pmf-${i}`), answer,
      experience: rng.weighted([["first", 40], ["few", 40], ["many", 20]] as const), status: "actioned",
    });
  });
  const priceCounts: Record<number, { yes: number; maybe: number; no: number }> = {
    3: { yes: 14, maybe: 10, no: 12 },
    5: { yes: 7, maybe: 11, no: 18 },
    8: { yes: 2, maybe: 12, no: 22 },
  };
  for (const [price, counts] of Object.entries(priceCounts)) {
    const answers = rng.shuffle([
      ...Array<string>(counts.yes).fill("yes"), ...Array<string>(counts.maybe).fill("maybe"), ...Array<string>(counts.no).fill("no"),
    ]);
    answers.forEach((answer, i) => {
      feedback.push({
        created_at: surveyDay(), type: "price_interest", visitor_hash: sha(`survey-price-${price}-${i}`),
        price_point_usd: Number(price), answer, status: "actioned",
      });
    });
  }

  // ---- backlog, linked to the feedback behind it ------------------------
  const backlog: Row[] = BACKLOG.map((b, i) => ({
    id: rng.uuid(),
    created_at: new Date(now - (12 - i) * DAY).toISOString(),
    updated_at: new Date(now - Math.max(0, 6 - i) * DAY).toISOString(),
    ...b,
    notes: null,
  }));
  const backlogByTheme = new Map(backlog.map((b) => [String(b.theme), String(b.id)]));
  for (const f of feedback) {
    const theme = f.theme as string | null | undefined;
    if (theme && backlogByTheme.has(theme) && (f.status === "triaged" || f.status === "actioned") && rng.chance(0.7)) {
      f.backlog_id = backlogByTheme.get(theme);
    }
  }

  // ---- cost rates (ILLUSTRATIVE) ----------------------------------------
  const note = "ILLUSTRATIVE demo number, not a real price";
  const costRates: Row[] = [
    { metric: "zhipu_chat", usd_per_call: 0.0008, note },
    { metric: "zhipu_vision", usd_per_call: 0.004, note },
    { metric: "vision_frames", usd_per_call: 0, note: "informational" },
    { metric: "google_geocode", usd_per_call: 0.005, note },
    { metric: "google_places", usd_per_call: 0.017, note },
    { metric: "nominatim", usd_per_call: 0, note: "free (usage policy applies)" },
    { metric: "compute_seconds", usd_per_call: 0.000018, note },
  ];

  // ---- Firestore documents ----------------------------------------------
  const docs: Array<[string, Doc]> = [];
  const completedToday = runs.filter(
    (r) => r.mode === "live" && r.status !== "rejected" && !r.cache_hit && Date.parse(String(r.created_at)) >= Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate())
  ).length;
  docs.push([
    `usage_counters/global_${dayKey(nowDate)}`,
    { count: completedToday, updatedAt: nowDate.toISOString(), expireAt: new Date(now + 2 * DAY) },
  ]);

  for (let d = 0; d < 28; d++) {
    const day = new Date(now - d * DAY);
    docs.push([
      `metric_counters/list_remote_open_${dayKey(day)}`,
      { name: "list_remote_open", count: d < HISTORY_DAYS ? rng.int(1, 4) : 0, expireAt: new Date(now + 400 * DAY) },
    ]);
  }

  const h = experimentHistory(now);
  const iso = (t: number) => new Date(t).toISOString();
  const eg10 = { treatmentPercent: 10, params: {}, note: "Canary: 10% for two days", updatedAt: iso(h.emailGateStart) };
  const eg20 = { treatmentPercent: 20, params: {}, note: "Guardrails clean after two days", updatedAt: iso(h.emailGateRamp) };
  const em10 = { treatmentPercent: 10, params: { model: "glm-4-air" }, note: "Try the cheaper model on 10%", updatedAt: iso(h.modelStart) };
  docs.push(["config/experiments", { email_gate: eg20, extraction_model: em10 }]);

  const pausedAt = now - 2 * DAY - 3 * HOUR;
  const resumedAt = pausedAt + 38 * MINUTE;
  docs.push(["config/runtime", { generationEnabled: true, updatedAt: iso(resumedAt), note: "Quota restored", until: null, actor: "bob" }]);

  const audit = (id: string, entry: Doc) => docs.push([`admin_audit/${id}`, entry]);
  audit("demo-a1", { action: "experiment_update", enabled: true, detail: "email_gate: 0% → 10%", at: iso(h.emailGateStart), note: eg10.note, actor: "bob", target: "email_gate", before: null, after: eg10 });
  audit("demo-a2", { action: "experiment_update", enabled: true, detail: "email_gate: 10% → 20%", at: iso(h.emailGateRamp), note: eg20.note, actor: "bob", target: "email_gate", before: eg10, after: eg20 });
  audit("demo-a3", { action: "experiment_update", enabled: true, detail: "extraction_model: 0% → 10%", at: iso(h.modelStart), note: em10.note, actor: "alice", target: "extraction_model", before: null, after: em10 });
  audit("demo-a4", { action: "pause_generation", enabled: false, detail: `paused generation until ${iso(pausedAt + HOUR).slice(11, 16)} UTC`, at: iso(pausedAt), note: "Google quota alert, checking", actor: "bob", target: "generation", before: null, after: { enabled: false, until: iso(pausedAt + HOUR) } });
  audit("demo-a5", { action: "resume_generation", enabled: true, detail: "resumed generation", at: iso(resumedAt), note: "Quota restored", actor: "bob", target: "generation", before: { enabled: false, until: iso(pausedAt + HOUR) }, after: { enabled: true } });

  // Leads: a few dozen people who left an email, a handful on the paid-plan waitlist.
  for (let i = 0; i < 78; i++) {
    const created = now - rng.between(0.1, 14) * DAY;
    const treatment = created >= h.emailGateStart && rng.chance(0.2);
    docs.push([
      `leads/${sha(`demo-lead-${i}`)}`,
      {
        email: `demo.user${String(i + 1).padStart(3, "0")}@example.invalid`,
        createdAt: iso(created),
        updatedAt: iso(created + rng.int(0, 5) * DAY),
        generationCount: rng.int(1, 12),
        source: treatment ? "gate_after" : "gate_before",
        ...(i < 11 ? { proWaitlist: true, proWaitlistAt: iso(created + HOUR) } : {}),
      },
    ]);
  }

  return { runs, feedback, backlog, costRates, docs };
}

/**
 * A replayable incident: Google rejects geocoding requests, so runs fall back to the free geocoder
 * and the console's banner fires. It is the same failure mode as the one the project started with.
 */
export function buildIncident(nowDate: Date, seed = 77): Row[] {
  const rng = new Rng(seed + nowDate.getTime());
  const now = nowDate.getTime();
  const ctx = newContext();
  const runs: Row[] = [];
  for (let i = 0; i < 14; i++) {
    const run = makeRun(rng, ctx, {
      at: now - rng.int(30, 11 * 60) * 1000,
      now,
      forceIssues: [
        { stage: "geocode", code: "GEOCODE_DENIED", count: 1, message: "REQUEST_DENIED: This API is not activated on your API project." },
        ...(rng.chance(0.35) ? [{ stage: "enrich" as Stage, code: "PLACES_ENRICH_FAILED", count: 1, message: "HTTP 403: API not enabled" }] : []),
      ],
    });
    runs.push({ ...run, subject_hash: sha(`incident-${nowDate.getTime()}-${i}`), experiments: {} });
  }
  return runs;
}

/**
 * Two trips for the demo traveller (lib/trips): one planned with friends who have already voted, and a
 * friend's trip to join through its invite link, /join/demo-invite-to-lisbon_.
 */
function loadDemoTrips(db: MemoryFirestore, supabase: MemorySupabase): void {
  const [paris, lisbon] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const place = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
  const video = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`;
  const me = "demo-traveller";

  for (const [uid, displayName] of [["demo-maya", "Maya"], ["demo-leo", "Leo"]]) {
    db.docs.set(`users/${uid}`, { displayName, email: null, providers: [], lists: [] });
  }
  supabase.load("trips", [
    { id: paris, owner_uid: me, name: "Paris with friends", destination: "Paris, France", start_date: "2027-05-01", day_count: 4 },
    { id: lisbon, owner_uid: "demo-maya", name: "Lisbon long weekend", destination: "Lisbon, Portugal", day_count: 3 },
  ]);
  supabase.load("trip_members", [
    { trip_id: paris, uid: me, role: "owner", joined_at: "2026-12-01T10:00:00.000Z" },
    { trip_id: paris, uid: "demo-maya", role: "editor", joined_at: "2026-12-02T10:00:00.000Z" },
    { trip_id: paris, uid: "demo-leo", role: "editor", joined_at: "2026-12-03T10:00:00.000Z" },
    { trip_id: lisbon, uid: "demo-maya", role: "owner", joined_at: "2026-12-01T10:00:00.000Z" },
  ]);
  supabase.load("trip_invites", [{ trip_id: lisbon, token: "demo-invite-to-lisbon_" }]);
  const link = (n: number) => `https://www.tiktok.com/@demo/video/700000000000000000${n}`;
  supabase.load(
    "trip_sources",
    [1, 2, 3].map((n) => ({
      id: video(n), trip_id: paris, added_by: me, url: link(n), video_key: `tiktok:700000000000000000${n}`, platform: "tiktok",
      ...(n === 3 ? { status: "failed", error_code: "NO_PLACES_FOUND" } : { status: "done", places_found: 3 }),
    }))
  );
  const places: Array<[string, number, number, number[], Row]> = [
    ["Louvre Museum", 48.8606, 2.3376, [1, 2], { rating: 4.7, openingHours: "9:00 AM – 6:00 PM", priceLabel: "€22", typicalDurationMinutes: 180, whyVisit: "The Mona Lisa and one of the largest art collections in the world." }],
    ["Sainte-Chapelle", 48.8554, 2.345, [1], { rating: 4.7, openingHours: "9:00 AM – 5:00 PM", priceLabel: "€13", typicalDurationMinutes: 60, whyVisit: "Fifteen tall walls of medieval stained glass." }],
    ["Canal Saint-Martin", 48.8709, 2.3655, [2], { rating: 4.5, priceLabel: "Free", typicalDurationMinutes: 90, whyVisit: "Iron footbridges, cafés and picnics by the water." }],
    ["Le Marais", 48.8575, 2.3594, [1, 2], { rating: 4.6, priceLabel: "Free", typicalDurationMinutes: 120, whyVisit: "Old streets full of small shops and falafel counters." }],
  ];
  supabase.load(
    "trip_places",
    places.map(([name, lat, lng, videos, details], i) => ({
      id: place(i + 1), trip_id: paris, name, lat, lng, details, source_ids: videos.map(video),
    }))
  );
  const ratings: Array<[string, number, string]> = [
    ["demo-maya", 1, "want"], ["demo-maya", 2, "want"], ["demo-maya", 3, "skip"],
    ["demo-leo", 1, "maybe"], ["demo-leo", 3, "skip"], ["demo-leo", 4, "want"],
  ];
  supabase.load("place_ratings", ratings.map(([uid, n, rating]) => ({ trip_id: paris, place_id: place(n), uid, rating })));
}

/** Put a generated data set into the in-memory stores. */
export function loadDemoData(db: MemoryFirestore, supabase: MemorySupabase, data: DemoData): void {
  supabase.load("generation_runs", data.runs);
  supabase.load("feedback_events", data.feedback);
  supabase.load("backlog_items", data.backlog);
  supabase.load("api_cost_rates", data.costRates);
  for (const [path, doc] of data.docs) db.docs.set(path, doc);
  loadDemoTrips(db, supabase);
}
