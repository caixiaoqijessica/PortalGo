/**
 * Server only. The day plan kept with a saved list, in the same document as the list's private copy
 * (`saved_lists/{uid}_{listId}.plan`), so removing the list or the account removes the plan too.
 */
import { isItineraryId } from "../cache/result-store";
import { getFirestoreDb } from "../firebase-admin";
import { cleanPlan, parsePlan, type SavedPlan } from "../plan-store";
import type { Itinerary } from "../types";
import { listRef, listsOf, userRef } from "./refs";

export type PlanOutcome = { ok: true; plan: SavedPlan | null } | { ok: false; reason: "not_found" | "bad_plan" };

function placeIdsOf(payload: unknown): Set<string> | null {
  try {
    return new Set((JSON.parse(payload as string) as Itinerary).places.map((p) => p.id));
  } catch {
    return null;
  }
}

export async function getPlan(uid: string, listId: string): Promise<PlanOutcome> {
  if (!isItineraryId(listId)) return { ok: false, reason: "not_found" };
  const data = (await listRef(uid, listId).get()).data();
  const ids = placeIdsOf(data?.payload);
  if (!ids) return { ok: false, reason: "not_found" };
  return { ok: true, plan: parsePlan(typeof data?.plan === "string" ? data.plan : null, ids) };
}

/**
 * Keep this plan, unless a newer one is already stored (made on another device). Answers with the plan
 * that is now stored, so the browser can show the newest one.
 */
export async function putPlan(uid: string, listId: string, raw: unknown, now: Date = new Date()): Promise<PlanOutcome> {
  if (!isItineraryId(listId)) return { ok: false, reason: "not_found" };
  const ref = listRef(uid, listId);
  const owner = userRef(uid);
  return getFirestoreDb().runTransaction(async (tx) => {
    const [snap, ownerSnap] = await tx.getAll(ref, owner);
    const data = snap.data();
    const ids = placeIdsOf(data?.payload);
    if (!ids) return { ok: false, reason: "not_found" } as const;
    const plan = cleanPlan(raw, ids);
    if (!plan) return { ok: false, reason: "bad_plan" } as const;

    const stored = parsePlan(typeof data?.plan === "string" ? data.plan : null, ids);
    if (stored && (stored.updatedAt ?? "") > (plan.updatedAt ?? "")) return { ok: true, plan: stored } as const;

    // A device whose clock runs ahead must not block every later edit from the others.
    const iso = now.toISOString();
    if (plan.updatedAt && plan.updatedAt > iso) plan.updatedAt = iso;
    tx.set(ref, { plan: JSON.stringify(plan) }, { merge: true });
    const lists = listsOf(ownerSnap.data());
    if (lists.some((l) => l.id === listId && !l.hasPlan)) {
      tx.set(owner, { lists: lists.map((l) => (l.id === listId ? { ...l, hasPlan: true } : l)) }, { merge: true });
    }
    return { ok: true, plan } as const;
  });
}
