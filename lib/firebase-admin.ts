import { createHash } from "crypto";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { isDemoMode } from "./demo/mode";
import { getDemoStores } from "./demo/store";

let app: App | undefined;
let firestore: Firestore | undefined;

function getPrivateKey(): string | null {
  const raw = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!raw) return null;
  return raw.replace(/\\n/g, "\n");
}

export function isFirebaseConfigured(): boolean {
  // Demo mode brings its own in-memory store (see lib/demo/mode.ts for when it may turn on).
  if (isDemoMode()) return true;
  return Boolean(
    process.env.FIREBASE_PROJECT_ID?.trim() &&
      process.env.FIREBASE_CLIENT_EMAIL?.trim() &&
      getPrivateKey()
  );
}

/** The shared Firebase Admin app (also used by Firebase Authentication, see lib/auth/server.ts). */
export function getFirebaseApp(): App {
  if (app) return app;

  const existing = getApps()[0];
  if (existing) {
    app = existing;
    return app;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = getPrivateKey();

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      "Firebase is not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY."
    );
  }

  app = initializeApp({
    credential: cert({
      projectId,
      clientEmail,
      privateKey,
    }),
  });

  return app;
}

export function getFirestoreDb(): Firestore {
  if (isDemoMode()) return getDemoStores().db as unknown as Firestore;
  if (!firestore) {
    firestore = getFirestore(getFirebaseApp());
  }
  return firestore;
}

function emailDocId(email: string): string {
  return createHash("sha256").update(email).digest("hex");
}

export async function saveLeadEmail(
  email: string,
  options?: {
    incrementGeneration?: boolean;
    /** Where the email was captured (e.g. gate_before / gate_after). Stored on first capture only. */
    source?: string;
    /**
     * Mark the lead as having joined the paid-plan waitlist. Unlike `source` this is applied
     * even when the lead already exists, because it is a separate, stronger signal of interest.
     */
    waitlist?: boolean;
  }
): Promise<void> {
  const db = getFirestoreDb();
  const docId = emailDocId(email);
  const ref = db.collection("leads").doc(docId);
  const now = new Date().toISOString();
  const existing = await ref.get();

  if (existing.exists) {
    const update: Record<string, unknown> = {
      email,
      updatedAt: now,
    };
    if (options?.incrementGeneration) {
      update.generationCount = (existing.data()?.generationCount ?? 0) + 1;
    }
    if (options?.waitlist) {
      update.proWaitlist = true;
      update.proWaitlistAt = now;
    }
    await ref.update(update);
    return;
  }

  await ref.set({
    email,
    createdAt: now,
    updatedAt: now,
    generationCount: options?.incrementGeneration ? 1 : 0,
    source: options?.source ?? "unknown",
    ...(options?.waitlist ? { proWaitlist: true, proWaitlistAt: now } : {}),
  });
}

/** The stored lead record for an email (what the account export hands back), or null. */
export async function getLeadByEmail(
  email: string
): Promise<Record<string, unknown> | null> {
  const snap = await getFirestoreDb().collection("leads").doc(emailDocId(email)).get();
  return snap.exists ? (snap.data() ?? null) : null;
}

/** Remove the lead record for an email (part of deleting an account). Missing is not an error. */
export async function deleteLeadByEmail(email: string): Promise<void> {
  await getFirestoreDb().collection("leads").doc(emailDocId(email)).delete();
}

/** How many people joined the paid-plan waitlist (a stronger signal than a survey answer). */
export async function countProWaitlist(): Promise<number> {
  const snap = await getFirestoreDb()
    .collection("leads")
    .where("proWaitlist", "==", true)
    .count()
    .get();
  return snap.data().count;
}
