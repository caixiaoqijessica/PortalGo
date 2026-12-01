import { NextResponse } from "next/server";
import { isValidEmail, normalizeEmail } from "@/lib/email-utils";
import { isFirebaseConfigured, saveLeadEmail } from "@/lib/firebase-admin";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawEmail = body?.email as string | undefined;

    if (!rawEmail || typeof rawEmail !== "string") {
      return NextResponse.json(
        { error: "email is required" },
        { status: 400 }
      );
    }

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      return NextResponse.json(
        { error: "Please enter a valid email address" },
        { status: 400 }
      );
    }

    if (!isFirebaseConfigured()) {
      return NextResponse.json(
        {
          error:
            "Email storage is not configured. Set Firebase env vars on the server.",
        },
        { status: 503 }
      );
    }

    // Where the email was captured, for the email-gate experiment. Unknown values are ignored.
    const source = ["gate_before", "gate_after", "pro_waitlist"].includes(
      body?.source
    )
      ? (body.source as string)
      : undefined;

    await saveLeadEmail(email, {
      source,
      waitlist: source === "pro_waitlist",
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to save email";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
