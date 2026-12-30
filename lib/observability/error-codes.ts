import type { GenerationStepId } from "../generation-progress";

/**
 * Error taxonomy for the generation pipeline.
 *
 * - fatal:     the run cannot produce a result; the user sees `userMessage`.
 * - reject:    a guardrail refused the request before any work was done (quota, rate limit,
 *              capacity, kill switch). Recorded as status `rejected`, not `failed`, so it
 *              does not count against reliability.
 * - degrading: the run continued with a fallback but quality or cost is affected.
 * - info:      routine, expected misses; recorded for visibility only.
 *
 * Keep codes stable: they are stored in `generation_runs` and used in dashboards/alerts.
 */
export type Severity = "fatal" | "reject" | "degrading" | "info";

type CodeDefinition = {
  severity: Severity;
  /** Would a user retry plausibly succeed without changing the input? */
  retryable: boolean;
  /**
   * The failure is down to the submitted video, not to us (no places named, nothing to read).
   * Such runs keep their quota slot; every other failure refunds it.
   */
  blamesInput?: boolean;
  /** Safe to show to end users: says what happened and what to do next. */
  userMessage: string;
};

export const ERROR_CODES = {
  // --- fatal ---------------------------------------------------------------
  GUARDRAIL_CHECK_FAILED: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "We couldn't start your request just now. Please try again in a moment.",
  },
  LLM_NOT_CONFIGURED: {
    severity: "fatal",
    retryable: false,
    userMessage:
      "Place extraction is temporarily unavailable. Please try again later.",
  },
  VIDEO_UNREADABLE: {
    severity: "fatal",
    retryable: false,
    userMessage:
      "We couldn't open this video. It may be private or deleted, or its site may be refusing us right now. " +
      "Check the link, or try another video.",
  },
  INSUFFICIENT_SOURCE_TEXT: {
    severity: "fatal",
    retryable: false,
    blamesInput: true,
    userMessage:
      "We couldn't read enough text from this video (no caption or on-screen text). " +
      "Try a video that names its places in the caption or on screen.",
  },
  NO_PLACES_FOUND: {
    severity: "fatal",
    retryable: false,
    blamesInput: true,
    userMessage:
      "We couldn't find any place names in this video. " +
      "Try a video where venue names are written in the caption or shown on screen.",
  },
  LLM_RATE_LIMITED: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "We're getting a lot of requests right now. Please try again in a few minutes.",
  },
  LLM_REQUEST_FAILED: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "Our AI service had a problem reading this video. Please try again in a minute.",
  },
  LLM_BAD_JSON: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "We couldn't understand the AI's answer for this video. Please try again.",
  },
  INTERNAL_ERROR: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "Something went wrong on our side. Please try again in a minute.",
  },

  // --- rejected by a guardrail before any work was done --------------------
  GENERATION_PAUSED: {
    severity: "reject",
    retryable: true,
    userMessage: "PortalGo is paused for maintenance. Please try again soon.",
  },
  CAPACITY_REACHED: {
    severity: "reject",
    retryable: true,
    userMessage:
      "PortalGo has reached its daily capacity. Please try again tomorrow.",
  },
  DAILY_QUOTA_EXCEEDED: {
    severity: "reject",
    retryable: false,
    userMessage:
      "You've reached today's limit for free lists. Please come back tomorrow.",
  },
  TRIP_ALLOWANCE_REACHED: {
    severity: "reject",
    retryable: false,
    userMessage:
      "You've used this month's trip videos. Add this link again next month.",
  },
  RATE_LIMITED: {
    severity: "reject",
    retryable: true,
    userMessage:
      "You're going a bit fast. Please wait a little while and try again.",
  },

  // --- degrading (pipeline continued with a fallback) ----------------------
  LEAD_STORE_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "The usage counter for this email could not be updated.",
  },
  LIST_SAVE_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "We couldn't save this list to your account. You can save it from the list page.",
  },
  DEADLINE_EXCEEDED: {
    severity: "degrading",
    retryable: true,
    userMessage: "This video took too long to process. Please try again.",
  },
  VIDEO_PAGE_UNREACHABLE: {
    severity: "degrading",
    retryable: true,
    userMessage: "The video page could not be reached.",
  },
  PLATFORM_BLOCKED: {
    severity: "degrading",
    retryable: false,
    userMessage: "The video platform refused our request.",
  },
  PLATFORM_PARSE_FAILED: {
    severity: "degrading",
    retryable: false,
    userMessage: "The video page format was not recognised.",
  },
  VIDEO_DOWNLOAD_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "The video could not be downloaded for on-screen text.",
  },
  FRAME_EXTRACTION_FAILED: {
    severity: "degrading",
    retryable: false,
    userMessage: "Video frames could not be extracted.",
  },
  VISION_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "On-screen text could not be read.",
  },
  GEOCODE_DENIED: {
    severity: "degrading",
    retryable: false,
    userMessage: "Google geocoding rejected the request (key, API or quota).",
  },
  GEOCODE_REQUEST_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "A geocoding request failed.",
  },
  GEOCODE_NO_RESULT: {
    severity: "degrading",
    retryable: false,
    userMessage: "Some places could not be located on the map.",
  },
  PLACES_ENRICH_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "Place details (photos, hours, ratings) could not be fetched.",
  },
  PERSIST_FAILED: {
    severity: "degrading",
    retryable: true,
    userMessage: "The result could not be saved for share links.",
  },

  // --- info (expected misses) ----------------------------------------------
  UPSTREAM_RETRIED: {
    severity: "info",
    retryable: false,
    userMessage: "An upstream call was retried after a transient failure.",
  },
  CACHE_UNAVAILABLE: {
    severity: "info",
    retryable: false,
    userMessage: "The result cache could not be read.",
  },
  OEMBED_UNAVAILABLE: {
    severity: "info",
    retryable: false,
    userMessage: "oEmbed metadata was unavailable.",
  },
  HIGHLIGHT_FAILED: {
    severity: "info",
    retryable: false,
    userMessage: "A place highlight could not be generated.",
  },
} as const satisfies Record<string, CodeDefinition>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function describeCode(code: ErrorCode): CodeDefinition {
  return ERROR_CODES[code];
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(ERROR_CODES, value)
  );
}

/** An error that carries a taxonomy code and the pipeline stage it happened in. */
export class PipelineError extends Error {
  readonly code: ErrorCode;
  /** Pipeline stage, or null when the request was refused before the pipeline started. */
  readonly stage: GenerationStepId | null;
  readonly retryable: boolean;
  /** Safe for end users. */
  readonly userMessage: string;

  constructor(
    code: ErrorCode,
    stage: GenerationStepId | null,
    detail?: string,
    options?: { cause?: unknown }
  ) {
    const def = ERROR_CODES[code];
    super(detail ? `${code}: ${detail}` : code, options);
    this.name = "PipelineError";
    this.code = code;
    this.stage = stage;
    this.retryable = def.retryable;
    this.userMessage = def.userMessage;
  }
}

/** Normalise any thrown value into a PipelineError. Unknown errors become INTERNAL_ERROR. */
export function toPipelineError(
  err: unknown,
  fallbackStage: GenerationStepId
): PipelineError {
  if (err instanceof PipelineError) return err;
  const detail = err instanceof Error ? err.message : String(err);
  return new PipelineError("INTERNAL_ERROR", fallbackStage, detail, {
    cause: err,
  });
}
