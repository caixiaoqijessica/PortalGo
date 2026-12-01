/** Browser helper for storing an email lead, shared by the landing page and the export gate. */
export type LeadSource = "gate_before" | "gate_after" | "pro_waitlist";

export async function submitLead(
  email: string,
  source: LeadSource
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const response = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, source }),
    });
    if (response.ok) return { ok: true };

    try {
      const data = (await response.json()) as { error?: string };
      return { ok: false, message: data.error ?? "Could not save email" };
    } catch {
      return { ok: false, message: "Could not save email" };
    }
  } catch {
    return {
      ok: false,
      message: "We couldn't reach PortalGo. Check your connection and try again.",
    };
  }
}
