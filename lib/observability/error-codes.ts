import type { GenerationStepId } from "../generation-progress";

/**
 * Error taxonomy for the generation pipeline.
 *
 * - fatal:     the run cannot produce a result; the user sees `userMessage`.
 * - degrading: the run continued with a fallback but quality or cost is affected.
 * - info:      routine, expected misses; recorded for visibility only.
 *
 * Keep codes stable: they are stored in `generation_runs` and used in dashboards/alerts.
 */
export type Severity = "fatal" | "degrading" | "info";

type CodeDefinition = {
  severity: Severity;
  /** Would a user retry plausibly succeed without changing the input? */
  retryable: boolean;
  /** Safe to show to end users: says what happened and what to do next. */
  userMessage: string;
};

export const ERROR_CODES = {
  // --- fatal ---------------------------------------------------------------
  LEAD_STORE_FAILED: {
    severity: "fatal",
    retryable: true,
    userMessage:
      "We couldn't save your email just now. Please try again in a moment.",
  },
  LLM_NOT_CONFIGURED: {
    severity: "fatal",
    retryable: false,
    userMessage:
      "Place extraction is temporarily unavailable. Please try again later.",
  },
  INSUFFICIENT_SOURCE_TEXT: {
    severity: "fatal",
    retryable: false,
    userMessage:
      "We couldn't read enough text from this video (no caption or on-screen text). " +
      "Try a video that names its places in the caption or on screen.",
  },
  NO_PLACES_FOUND: {
    severity: "fatal",
    retryable: false,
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

  // --- degrading (pipeline continued with a fallback) ----------------------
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
  return typeof value === "string" && value in ERROR_CODES;
}

/** An error that carries a taxonomy code and the pipeline stage it happened in. */
export class PipelineError extends Error {
  readonly code: ErrorCode;
  readonly stage: GenerationStepId;
  readonly retryable: boolean;
  /** Safe for end users. */
  readonly userMessage: string;

  constructor(
    code: ErrorCode,
    stage: GenerationStepId,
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
