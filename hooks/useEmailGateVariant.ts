"use client";

import { useEffect, useState } from "react";
import { fetchWithTimeout } from "@/lib/http";
import { setExperimentContext, trackEvent } from "@/lib/analytics";
import { getVisitorId } from "@/lib/visitor";

export type EmailGateVariant = "control" | "treatment";

/** What the server said for this visitor. "off" = the experiment isn't running. */
type Cached = EmailGateVariant | "off";

const CACHE_KEY = "portalgo_exp_email_gate";
const EXPOSED_KEY = "portalgo_exp_email_gate_exposed";

function readCache(): Cached | null {
  try {
    const v = sessionStorage.getItem(CACHE_KEY);
    return v === "control" || v === "treatment" || v === "off" ? v : null;
  } catch {
    return null;
  }
}

function writeCache(value: Cached): void {
  try {
    sessionStorage.setItem(CACHE_KEY, value);
  } catch {
    // Storage blocked: the arm is simply re-fetched on the next page.
  }
}

/** Log exposure once per session, only while the experiment is actually running. */
function logExposureOnce(variant: EmailGateVariant): void {
  try {
    if (sessionStorage.getItem(EXPOSED_KEY)) return;
    sessionStorage.setItem(EXPOSED_KEY, "1");
  } catch {
    // Without storage we may log twice; acceptable.
  }
  trackEvent("experiment_exposure", { experiment: "email_gate", variant });
}

/**
 * Which arm of the email-gate experiment this visitor is in.
 *
 *  - `control`:   email is asked for before generating (today's behaviour).
 *  - `treatment`: the list is shown first and the email is asked for at export.
 *
 * Fails safe: until the server answers, and on any error, the visitor is in `control`. The arm
 * is cached for the session so it can't change under the user, and attached to every analytics
 * event as `exp_email_gate`.
 */
export function useEmailGateVariant(): { variant: EmailGateVariant; ready: boolean } {
  const [state, setState] = useState<{ variant: EmailGateVariant; ready: boolean }>({
    variant: "control",
    ready: false,
  });

  useEffect(() => {
    let cancelled = false;

    const apply = (value: Cached) => {
      if (cancelled) return;
      const variant: EmailGateVariant = value === "treatment" ? "treatment" : "control";
      if (value !== "off") {
        setExperimentContext({ email_gate: variant });
        logExposureOnce(variant);
      } else {
        setExperimentContext({});
      }
      setState({ variant, ready: true });
    };

    async function load() {
      const cached = readCache();
      if (cached) {
        apply(cached);
        return;
      }

      let result: Cached = "off";
      try {
        const response = await fetchWithTimeout(
          `/api/experiments?vid=${encodeURIComponent(getVisitorId())}`,
          undefined,
          { timeoutMs: 4_000 }
        );
        if (response.ok) {
          const data = (await response.json()) as { email_gate?: string };
          if (data.email_gate === "treatment") result = "treatment";
          else if (data.email_gate === "control") result = "control";
        }
      } catch {
        // Any failure means control, so the product behaves as it does today.
      }
      writeCache(result);
      apply(result);
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
