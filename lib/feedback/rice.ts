/**
 * RICE prioritisation for the product backlog: score = (Reach × Impact × Confidence) / Effort.
 * Pure and shared by the admin form (validation) and the page (display).
 */
export const BACKLOG_STATUSES = [
  "idea",
  "planned",
  "in_progress",
  "shipped",
  "wont_do",
] as const;
export type BacklogStatus = (typeof BACKLOG_STATUSES)[number];

export const IMPACT_SCALE = [
  { value: 3, label: "3 · Massive" },
  { value: 2, label: "2 · High" },
  { value: 1, label: "1 · Medium" },
  { value: 0.5, label: "0.5 · Low" },
  { value: 0.25, label: "0.25 · Minimal" },
] as const;

export const CONFIDENCE_SCALE = [
  { value: 1, label: "100% · evidence from data" },
  { value: 0.8, label: "80% · some evidence" },
  { value: 0.5, label: "50% · a guess" },
] as const;

export type BacklogInput = {
  id?: string;
  title: string;
  theme: string | null;
  description: string | null;
  /** Users affected per month (estimate). */
  reach: number;
  impact: number;
  confidence: number;
  /** Person-weeks. */
  effort: number;
  status: BacklogStatus;
  notes: string | null;
};

export type BacklogItem = BacklogInput & {
  id: string;
  created_at: string;
  updated_at: string;
  rice_score: number;
};

export function riceScore(
  reach: number,
  impact: number,
  confidence: number,
  effort: number
): number {
  if (!(effort > 0)) return 0;
  return Math.round(((reach * impact * confidence) / effort) * 100) / 100;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .trim()
    .slice(0, max);
}

export function parseBacklogInput(
  raw: Record<string, unknown>
): { ok: true; value: BacklogInput } | { ok: false; error: string } {
  const title = text(raw.title, 120);
  if (title.length < 3) return { ok: false, error: "Title needs at least 3 characters." };

  const reach = Number(raw.reach);
  if (!Number.isInteger(reach) || reach < 0 || reach > 1_000_000) {
    return { ok: false, error: "Reach must be a whole number from 0 to 1,000,000 (users per month)." };
  }

  const impact = Number(raw.impact);
  if (!IMPACT_SCALE.some((i) => i.value === impact)) {
    return { ok: false, error: "Impact must be one of 3, 2, 1, 0.5, 0.25." };
  }

  const confidence = Number(raw.confidence);
  if (!CONFIDENCE_SCALE.some((c) => c.value === confidence)) {
    return { ok: false, error: "Confidence must be 100%, 80% or 50%." };
  }

  const effort = Number(raw.effort);
  if (!(effort > 0) || effort > 520) {
    return { ok: false, error: "Effort must be greater than 0 and at most 520 person-weeks." };
  }

  const status = BACKLOG_STATUSES.find((s) => s === raw.status);
  if (!status) return { ok: false, error: "Unknown status." };

  const theme = text(raw.theme, 40).toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const id = typeof raw.id === "string" && UUID_RE.test(raw.id) ? raw.id : undefined;

  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      title,
      theme: theme || null,
      description: text(raw.description, 1000) || null,
      reach,
      impact,
      confidence,
      effort: Math.round(effort * 10) / 10,
      status,
      notes: text(raw.notes, 1000) || null,
    },
  };
}
