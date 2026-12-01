/** Browser helper for sending feedback. Fire-and-forget safe: it never throws. */
import { trackEvent } from "../analytics";
import { getVisitorId } from "../visitor";
import type { FeedbackInput } from "./types";

export async function sendFeedback(
  input: FeedbackInput
): Promise<{ ok: boolean; message?: string }> {
  try {
    const response = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, visitorId: getVisitorId() }),
    });

    if (!response.ok) {
      let message = "We couldn't send that just now. Please try again.";
      try {
        const data = (await response.json()) as { error?: string };
        if (data.error) message = data.error;
      } catch {
        // Keep the generic message.
      }
      return { ok: false, message };
    }

    // Analytics gets only the coarse shape, never any free text.
    if (input.type !== "export_outcome") {
      trackEvent("feedback_submitted", {
        feedback_type: input.type,
        ...(input.type === "rating" ? { rating: input.rating } : {}),
      });
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "We couldn't reach PortalGo. Please try again." };
  }
}
