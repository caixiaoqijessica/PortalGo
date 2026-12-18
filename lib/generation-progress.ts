import type { GenerationGoal } from "./types";

export type GenerationStepId =
  | "caption"
  | "vision"
  | "extract"
  | "geocode"
  | "enrich"
  | "finalize";

export type GenerationProgressEvent = {
  step: GenerationStepId;
  message: string;
  detail?: string;
  progress: number;
  subProgress?: { current: number; total: number };
};

export type ProgressReporter = (event: GenerationProgressEvent) => void;

export type PipelineStepDef = {
  id: GenerationStepId;
  label: string;
};

export function getPipelineSteps(goal: GenerationGoal): PipelineStepDef[] {
  return [
    { id: "caption", label: "Read video caption" },
    { id: "vision", label: "Read on-screen text" },
    { id: "extract", label: "Extract place names" },
    { id: "geocode", label: "Locate on map" },
    { id: "enrich", label: "Fetch place details" },
    {
      id: "finalize",
      label: goal === "places" ? "Prepare your list" : "Build itinerary",
    },
  ];
}

export function stepIndex(step: GenerationStepId): number {
  const order: GenerationStepId[] = [
    "caption",
    "vision",
    "extract",
    "geocode",
    "enrich",
    "finalize",
  ];
  return order.indexOf(step);
}

import type { Itinerary } from "./types";

export type StreamLine =
  /**
   * First line of every pipeline stream: the run's reference. Sent before any work so that even
   * if the connection drops mid-run the client can still show the user something to quote.
   */
  | { type: "started"; ref: string }
  | { type: "progress"; event: GenerationProgressEvent }
  | {
      type: "complete";
      itinerary: Itinerary;
      /**
       * Only present for a signed-in person: whether a copy was saved to their account. False means
       * the list is fine but the copy failed or the account is full, so the page can offer "Save".
       */
      savedToAccount?: boolean;
    }
  | {
      type: "error";
      /** Safe to show to the user. */
      message: string;
      /** Stable taxonomy code (see lib/observability/error-codes.ts). */
      code?: string;
      retryable?: boolean;
      /** Run reference (see lib/observability/run-ref.ts). */
      ref?: string;
    };
