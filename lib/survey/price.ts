/**
 * Research survey settings and the price-interest question's price points.
 *
 * Surveys are OFF unless SURVEY_ENABLED is set, so shipping this code changes nothing for users.
 * Price points are a product decision, so there are NO defaults: set PRICE_TEST_POINTS_USD
 * (e.g. "3,5,8") to ask the price question at all.
 *
 * Server-only (uses node:crypto).
 */
import { createHash } from "node:crypto";

export const MIN_PRICE_USD = 0.5;
export const MAX_PRICE_USD = 500;
export const MAX_PRICE_POINTS = 6;

export function surveyEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return ["true", "1", "on", "yes"].includes(
    (env.SURVEY_ENABLED ?? "").trim().toLowerCase()
  );
}

/** "3, 5,8" -> [3, 5, 8]. Ignores junk, dedupes, sorts, caps the list. */
export function parsePricePoints(raw: string | undefined): number[] {
  if (!raw) return [];
  const points = new Set<number>();
  for (const part of raw.split(",")) {
    const n = Number(part.trim());
    if (Number.isFinite(n) && n >= MIN_PRICE_USD && n <= MAX_PRICE_USD) {
      points.add(Math.round(n * 100) / 100);
    }
  }
  return [...points].sort((a, b) => a - b).slice(0, MAX_PRICE_POINTS);
}

/**
 * The one price point a visitor is asked about. Deterministic per visitor, so the answer is
 * attributable to a single price and the browser can't choose its own (the feedback API
 * re-computes it). Each visitor sees only one price: asking several would anchor the answers.
 */
export function pricePointFor(
  points: number[],
  visitorHash: string
): number | null {
  if (points.length === 0) return null;
  const digest = createHash("sha256").update(`price_point:${visitorHash}`).digest();
  return points[digest.readUInt32BE(0) % points.length];
}
