/**
 * Server-only. Persists feedback and the RICE-scored backlog in Supabase (service-role key,
 * row-level security on with no policies, same as the run log).
 *
 * Without Supabase configured, feedback is logged as one structured line WITHOUT the free text
 * (it can contain personal data) and the API still answers OK, so the product never breaks.
 */
import { getSupabaseAdmin } from "../supabase/admin";
import { hashVisitor } from "../observability/run-tracker";
import type { ParsedFeedback } from "./types";
import type { BacklogInput, BacklogItem } from "./rice";

export type TriageStatus = "new" | "triaged" | "actioned" | "dismissed";
export const TRIAGE_STATUSES: readonly TriageStatus[] = [
  "new",
  "triaged",
  "actioned",
  "dismissed",
];

export type FeedbackRow = {
  id: string;
  created_at: string;
  type:
    | "rating"
    | "wrong_place"
    | "suggestion"
    | "export_outcome"
    | "pmf"
    | "price_interest";
  itinerary_id: string | null;
  /** pmf / price_interest answer. */
  answer: string | null;
  experience: string | null;
  price_point_usd: number | null;
  rating: "up" | "down" | null;
  reasons: string[];
  place_name: string | null;
  reason: string | null;
  comment: string | null;
  kept_count: number | null;
  total_count: number | null;
  method: string | null;
  status: TriageStatus;
  theme: string | null;
  backlog_id: string | null;
};

function toRow(input: ParsedFeedback): Record<string, unknown> {
  const base = {
    type: input.type,
    visitor_hash: hashVisitor(input.visitorId),
    itinerary_id: "itineraryId" in input ? (input.itineraryId ?? null) : null,
  };
  switch (input.type) {
    case "rating":
      return {
        ...base,
        rating: input.rating,
        reasons: input.reasons,
        comment: input.comment ?? null,
      };
    case "wrong_place":
      return {
        ...base,
        place_name: input.placeName,
        reason: input.reason,
        comment: input.comment ?? null,
      };
    case "suggestion":
      return { ...base, comment: input.comment };
    case "export_outcome":
      return {
        ...base,
        kept_count: input.keptCount,
        total_count: input.totalCount,
        method: input.method,
      };
    case "pmf":
      return {
        ...base,
        answer: input.answer,
        experience: input.experience,
        comment: input.comment ?? null,
      };
    case "price_interest":
      return {
        ...base,
        answer: input.answer,
        experience: input.experience,
        price_point_usd: input.pricePointUsd,
      };
  }
}

export async function insertFeedback(
  input: ParsedFeedback
): Promise<{ stored: boolean }> {
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    console.log(
      JSON.stringify({
        event: "feedback",
        stored: false,
        type: input.type,
        ...(input.type === "rating"
          ? { rating: input.rating, reasons: input.reasons }
          : {}),
        ...(input.type === "wrong_place" ? { reason: input.reason } : {}),
        ...(input.type === "export_outcome"
          ? { kept: input.keptCount, total: input.totalCount, method: input.method }
          : {}),
        ...(input.type === "pmf" || input.type === "price_interest"
          ? { answer: input.answer }
          : {}),
      })
    );
    return { stored: false };
  }

  const { error } = await supabase.from("feedback_events").insert(toRow(input));
  if (error) {
    console.error(
      JSON.stringify({
        event: "feedback_persist_failed",
        type: input.type,
        supabase_code: error.code,
        message: error.message,
      })
    );
    throw new Error("feedback insert failed");
  }
  return { stored: true };
}

export type FeedbackQuery = {
  sinceDays: number;
  type?: FeedbackRow["type"];
  status?: TriageStatus;
  limit?: number;
};

const FEEDBACK_COLUMNS =
  "id,created_at,type,itinerary_id,answer,experience,price_point_usd,rating,reasons,place_name,reason,comment,kept_count,total_count,method,status,theme,backlog_id";

export async function listFeedback(
  query: FeedbackQuery
): Promise<{ rows: FeedbackRow[]; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };

  const since = new Date(Date.now() - query.sinceDays * 86_400_000).toISOString();
  let q = supabase
    .from("feedback_events")
    .select(FEEDBACK_COLUMNS)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(query.limit ?? 200);
  if (query.type) q = q.eq("type", query.type);
  if (query.status) q = q.eq("status", query.status);

  const { data, error } = await q;
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as FeedbackRow[] };
}

export async function updateTriage(
  id: string,
  change: { status: TriageStatus; theme: string | null; backlogId: string | null }
): Promise<{ error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { error: "Supabase is not configured." };
  const { error } = await supabase
    .from("feedback_events")
    .update({
      status: change.status,
      theme: change.theme,
      backlog_id: change.backlogId,
    })
    .eq("id", id);
  return error ? { error: error.message } : {};
}

const BACKLOG_COLUMNS =
  "id,created_at,updated_at,title,theme,description,reach,impact,confidence,effort,rice_score,status,notes";

export async function listBacklog(): Promise<{
  items: BacklogItem[];
  error?: string;
}> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { items: [], error: "Supabase is not configured." };

  const { data, error } = await supabase
    .from("backlog_items")
    .select(BACKLOG_COLUMNS)
    .order("rice_score", { ascending: false })
    .limit(500);
  if (error) return { items: [], error: error.message };

  return {
    items: (data ?? []).map((row) => ({
      ...row,
      reach: Number(row.reach),
      impact: Number(row.impact),
      confidence: Number(row.confidence),
      effort: Number(row.effort),
      rice_score: Number(row.rice_score),
    })) as BacklogItem[],
  };
}

/** Insert a new item, or update the one named by `input.id`. RICE is computed by the database. */
export async function saveBacklogItem(
  input: BacklogInput
): Promise<{ error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { error: "Supabase is not configured." };

  const row = {
    title: input.title,
    theme: input.theme,
    description: input.description,
    reach: input.reach,
    impact: input.impact,
    confidence: input.confidence,
    effort: input.effort,
    status: input.status,
    notes: input.notes,
  };

  const { error } = input.id
    ? await supabase
        .from("backlog_items")
        .update({ ...row, updated_at: new Date().toISOString() })
        .eq("id", input.id)
    : await supabase.from("backlog_items").insert(row);
  return error ? { error: error.message } : {};
}

export type SurveyRow = {
  type: "pmf" | "price_interest";
  answer: string | null;
  experience: string | null;
  price_point_usd: number | null;
  created_at: string;
};

/** Survey answers (product-market-fit and price interest) from the last `sinceDays`. */
export async function listSurveyRows(
  sinceDays: number
): Promise<{ rows: SurveyRow[]; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };

  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("feedback_events")
    .select("type,answer,experience,price_point_usd,created_at")
    .in("type", ["pmf", "price_interest"])
    .gte("created_at", since)
    .limit(5000);
  if (error) return { rows: [], error: error.message };

  return {
    rows: (data ?? []).map((r) => ({
      ...r,
      price_point_usd: r.price_point_usd == null ? null : Number(r.price_point_usd),
    })) as SurveyRow[],
  };
}

/** How many feedback items were tagged with a theme (set during triage). */
export async function countFeedbackByTheme(
  theme: string,
  sinceDays: number
): Promise<{ count: number | null; error?: string }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { count: null, error: "Supabase is not configured." };

  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
  const { count, error } = await supabase
    .from("feedback_events")
    .select("id", { count: "exact", head: true })
    .eq("theme", theme)
    .gte("created_at", since);
  return error ? { count: null, error: error.message } : { count: count ?? 0 };
}

/** Feedback events from the last `sinceDays`, only the columns experiments analysis needs. */
export async function listQualitySignals(sinceDays: number): Promise<{
  rows: Pick<
    FeedbackRow,
    "type" | "itinerary_id" | "rating" | "kept_count" | "total_count"
  >[];
  error?: string;
}> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { rows: [], error: "Supabase is not configured." };
  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("feedback_events")
    .select("type,itinerary_id,rating,kept_count,total_count")
    .in("type", ["rating", "export_outcome"])
    .gte("created_at", since)
    .limit(5000);
  if (error) return { rows: [], error: error.message };
  return { rows: (data ?? []) as never };
}
