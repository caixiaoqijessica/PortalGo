import { exportAccountData } from "@/lib/accounts/store";
import { guardAccount, jsonResponse } from "@/lib/auth/guard";

/** GET /api/account/export: everything PortalGo holds about the signed-in person, as one JSON file. */
export async function GET(request: Request) {
  const guard = await guardAccount(request, { verifiedOnly: true });
  if (!guard.ok) return guard.response;

  try {
    const data = await exportAccountData(guard.session);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="portalgo-account-data.json"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return jsonResponse({ error: "We couldn't prepare your data right now. Please try again.", code: "EXPORT_FAILED" }, 503);
  }
}
