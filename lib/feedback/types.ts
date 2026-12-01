/**
 * Feedback events and their validation. Pure and client-safe: the browser uses the same
 * constants for its forms that the server uses to validate.
 *
 * Four kinds:
 *  - rating:        thumbs up/down on a whole list, with reasons when down
 *  - wrong_place:   one place the user says is wrong
 *  - suggestion:    free text ("what's missing?"): the requirements-gathering channel
 *  - export_outcome: automatic, not user-written: how many of the extracted places the user
 *                   kept when exporting. "Kept ratio" is our extraction-quality proxy.
 */
import { isVisitorId } from "../visitor";

export const RATING_REASONS = [
  "wrong_places",
  "missing_places",
  "wrong_location",
  "bad_details",
  "too_slow",
  "other",
] as const;
export type RatingReason = (typeof RATING_REASONS)[number];

export const RATING_REASON_LABELS: Record<RatingReason, string> = {
  wrong_places: "Some places are wrong",
  missing_places: "Places are missing",
  wrong_location: "Map pins are off",
  bad_details: "Hours, photos or ratings are off",
  too_slow: "It took too long",
  other: "Something else",
};

export const WRONG_PLACE_REASONS = [
  "not_a_place",
  "wrong_location",
  "closed_or_gone",
  "duplicate",
  "other",
] as const;
export type WrongPlaceReason = (typeof WRONG_PLACE_REASONS)[number];

export const WRONG_PLACE_REASON_LABELS: Record<WrongPlaceReason, string> = {
  not_a_place: "This isn't a real place",
  wrong_location: "It's in the wrong spot on the map",
  closed_or_gone: "It's closed or doesn't exist",
  duplicate: "It's listed twice",
  other: "Something else",
};

export const EXPORT_METHODS = ["kml", "copy", "tabs"] as const;
export type ExportMethodName = (typeof EXPORT_METHODS)[number];

/** "How would you feel if you could no longer use PortalGo?" (the Sean Ellis product-market-fit question). */
export const PMF_ANSWERS = ["very", "somewhat", "not", "no_longer_use"] as const;
export type PmfAnswer = (typeof PMF_ANSWERS)[number];

export const PMF_ANSWER_LABELS: Record<PmfAnswer, string> = {
  very: "Very disappointed",
  somewhat: "Somewhat disappointed",
  not: "Not disappointed (it isn't that useful)",
  no_longer_use: "I no longer use it",
};

/** "Would you pay $X a month for a paid plan?" Asked at ONE price per visitor. */
export const PRICE_ANSWERS = ["yes", "maybe", "no"] as const;
export type PriceAnswer = (typeof PRICE_ANSWERS)[number];

export const PRICE_ANSWER_LABELS: Record<PriceAnswer, string> = {
  yes: "Yes, I'd pay that",
  maybe: "Maybe",
  no: "No",
};

/** How many lists this browser has completed, bucketed so answers can be read by experience. */
export const EXPERIENCE_BUCKETS = ["first", "few", "many"] as const;
export type Experience = (typeof EXPERIENCE_BUCKETS)[number];

export const MIN_PRICE_POINT = 0.5;
export const MAX_PRICE_POINT = 500;

export const MAX_COMMENT_LENGTH = 500;
export const MAX_PLACE_NAME_LENGTH = 120;
export const MAX_PLACES = 200;

export type FeedbackInput =
  | {
      type: "rating";
      itineraryId: string;
      rating: "up" | "down";
      reasons: RatingReason[];
      comment?: string;
    }
  | {
      type: "wrong_place";
      itineraryId: string;
      placeName: string;
      reason: WrongPlaceReason;
      comment?: string;
    }
  | { type: "suggestion"; comment: string; itineraryId?: string }
  | {
      type: "export_outcome";
      itineraryId: string;
      keptCount: number;
      totalCount: number;
      method: ExportMethodName;
    }
  | {
      type: "pmf";
      answer: PmfAnswer;
      experience: Experience;
      itineraryId?: string;
      /** Optional: "what is the main benefit you get?" */
      comment?: string;
    }
  | {
      type: "price_interest";
      answer: PriceAnswer;
      pricePointUsd: number;
      experience: Experience;
      itineraryId?: string;
    };

export type ParsedFeedback = FeedbackInput & { visitorId: string };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Collapse control characters and surrounding whitespace; keep newlines readable as spaces. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, max);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

function intInRange(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : null;
}

export function parseFeedback(
  body: unknown
): { ok: true; value: ParsedFeedback } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Body must be a JSON object." };
  }
  const b = body as Record<string, unknown>;

  if (!isVisitorId(b.visitorId)) {
    return { ok: false, error: "visitorId must be a UUID." };
  }
  const visitorId = b.visitorId;

  const itineraryId =
    typeof b.itineraryId === "string" && UUID_RE.test(b.itineraryId)
      ? b.itineraryId
      : null;

  const comment = cleanText(b.comment, MAX_COMMENT_LENGTH);

  switch (b.type) {
    case "rating": {
      const rating = oneOf(b.rating, ["up", "down"] as const);
      if (!itineraryId || !rating) {
        return { ok: false, error: "rating needs itineraryId and rating (up/down)." };
      }
      const rawReasons = Array.isArray(b.reasons) ? b.reasons : [];
      const reasons = [
        ...new Set(
          rawReasons
            .map((r) => oneOf(r, RATING_REASONS))
            .filter((r): r is RatingReason => r !== null)
        ),
      ];
      return {
        ok: true,
        value: {
          type: "rating",
          visitorId,
          itineraryId,
          rating,
          // Reasons only make sense for a thumbs-down.
          reasons: rating === "down" ? reasons : [],
          ...(comment ? { comment } : {}),
        },
      };
    }

    case "wrong_place": {
      const placeName = cleanText(b.placeName, MAX_PLACE_NAME_LENGTH);
      const reason = oneOf(b.reason, WRONG_PLACE_REASONS);
      if (!itineraryId || !placeName || !reason) {
        return {
          ok: false,
          error: "wrong_place needs itineraryId, placeName and a valid reason.",
        };
      }
      return {
        ok: true,
        value: {
          type: "wrong_place",
          visitorId,
          itineraryId,
          placeName,
          reason,
          ...(comment ? { comment } : {}),
        },
      };
    }

    case "suggestion": {
      if (comment.length < 3) {
        return { ok: false, error: "Please write a few words." };
      }
      return {
        ok: true,
        value: {
          type: "suggestion",
          visitorId,
          comment,
          ...(itineraryId ? { itineraryId } : {}),
        },
      };
    }

    case "export_outcome": {
      const total = intInRange(b.totalCount, 1, MAX_PLACES);
      const kept = intInRange(b.keptCount, 0, MAX_PLACES);
      const method = oneOf(b.method, EXPORT_METHODS);
      if (!itineraryId || total === null || kept === null || !method || kept > total) {
        return {
          ok: false,
          error: "export_outcome needs itineraryId, 0 ≤ keptCount ≤ totalCount, and a method.",
        };
      }
      return {
        ok: true,
        value: {
          type: "export_outcome",
          visitorId,
          itineraryId,
          keptCount: kept,
          totalCount: total,
          method,
        },
      };
    }

    case "pmf": {
      const answer = oneOf(b.answer, PMF_ANSWERS);
      const experience = oneOf(b.experience, EXPERIENCE_BUCKETS);
      if (!answer || !experience) {
        return { ok: false, error: "pmf needs a valid answer and experience." };
      }
      return {
        ok: true,
        value: {
          type: "pmf",
          visitorId,
          answer,
          experience,
          ...(itineraryId ? { itineraryId } : {}),
          ...(comment ? { comment } : {}),
        },
      };
    }

    case "price_interest": {
      const answer = oneOf(b.answer, PRICE_ANSWERS);
      const experience = oneOf(b.experience, EXPERIENCE_BUCKETS);
      const price = b.pricePointUsd;
      const validPrice =
        typeof price === "number" &&
        Number.isFinite(price) &&
        price >= MIN_PRICE_POINT &&
        price <= MAX_PRICE_POINT &&
        Math.round(price * 100) / 100 === price;
      if (!answer || !experience || !validPrice) {
        return {
          ok: false,
          error: "price_interest needs an answer, experience and a valid price.",
        };
      }
      return {
        ok: true,
        value: {
          type: "price_interest",
          visitorId,
          answer,
          experience,
          pricePointUsd: price,
          ...(itineraryId ? { itineraryId } : {}),
        },
      };
    }

    default:
      return { ok: false, error: "Unknown feedback type." };
  }
}
