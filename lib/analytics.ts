/**
 * GA4 funnel events (client only).
 *
 * Rules: never put emails, video URLs or other personal data in params. Use coarse values
 * (platform, counts, error codes, sign-in `method`). Register `platform`, `error_code` and `method` as custom
 * dimensions in GA4 (Admin → Custom definitions) to break reports down by them.
 * Event dictionary: docs/observability.md.
 */
export type AnalyticsEvent =
  | "list_opened"
  | "survey_shown"
  | "survey_answered"
  | "waitlist_joined"
  | "experiment_exposure"
  | "email_gate_shown"
  | "email_gate_dismissed"
  | "feedback_submitted"
  | "email_submitted"
  | "link_submitted"
  | "generation_started"
  | "generation_succeeded"
  | "generation_failed"
  | "places_viewed"
  | "place_selection_changed"
  | "export_opened"
  | "export_completed"
  | "export_failed"
  | "start_over_clicked"
  | "sign_in_started"
  | "sign_in_succeeded"
  | "sign_in_failed"
  | "sign_out"
  | "list_saved"
  | "lists_claimed"
  | "account_exported"
  | "trip_started"
  | "trip_videos_submitted"
  | "trip_place_voted"
  | "trip_invite_copied"
  | "trip_invite_accepted"
  | "account_deleted"
  | "share_opened"
  | "share_link_created"
  | "share_link_copied"
  | "share_name_toggled"
  | "share_plan_toggled"
  | "share_stopped"
  | "shared_list_saved"
  | "profile_viewed"
  | "profile_saved"
  | "profile_list_toggled"
  | "profile_link_copied"
  | "plan_created"
  | "plan_edited"
  | "plan_route_opened";

type Params = Record<string, string | number | boolean | null | undefined>;

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

// gtag.js only acts on `arguments` objects pushed to dataLayer (not arrays), and it replays
// anything queued before the script finished loading — so events are never lost.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function gtagPush(..._args: unknown[]) {
  // eslint-disable-next-line prefer-rest-params
  window.dataLayer!.push(arguments);
}

// Experiment arms are attached to every event as `exp_<experiment>` so any GA4 report can be
// segmented by arm. Set once the arm is known (see hooks/useEmailGateVariant).
let experimentContext: Record<string, string> = {};

export function setExperimentContext(context: Record<string, string>): void {
  experimentContext = { ...context };
}

export function trackEvent(name: AnalyticsEvent, params: Params = {}): void {
  if (typeof window === "undefined") return;
  if (!process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID) return;

  try {
    const clean: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(experimentContext)) {
      clean[`exp_${key}`] = value;
    }
    for (const [key, value] of Object.entries(params)) {
      if (value != null) clean[key] = value;
    }
    window.dataLayer = window.dataLayer || [];
    gtagPush("event", name, clean);
  } catch {
    // Analytics must never break the app.
  }
}
