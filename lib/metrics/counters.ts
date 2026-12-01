/**
 * Server-only. Cheap daily counters in Firestore for signals the run log can't see, e.g. how
 * often a saved list is opened in a browser that didn't create it (cross-device demand).
 *
 * One document per (metric, UTC day) with an atomic increment. Add a Firestore TTL policy on
 * `expireAt` to clean up. Recording must never break a request: callers ignore failures.
 */
import { FieldValue } from "firebase-admin/firestore";
import { getFirestoreDb } from "../firebase-admin";
import { dayKey } from "../guardrails/limits";

const COLLECTION = "metric_counters";
const RETENTION_DAYS = 400;
const DAY_MS = 86_400_000;

function docId(name: string, day: Date): string {
  return `${name}_${dayKey(day)}`;
}

export async function bumpMetric(name: string, now: Date = new Date()): Promise<void> {
  await getFirestoreDb()
    .collection(COLLECTION)
    .doc(docId(name, now))
    .set(
      {
        name,
        count: FieldValue.increment(1),
        expireAt: new Date(now.getTime() + RETENTION_DAYS * DAY_MS),
      },
      { merge: true }
    );
}

/** Sum of a metric over the last `days` UTC days, including today. */
export async function readMetricTotal(
  name: string,
  days: number,
  now: Date = new Date()
): Promise<number> {
  const db = getFirestoreDb();
  const refs = Array.from({ length: days }, (_, i) =>
    db.collection(COLLECTION).doc(docId(name, new Date(now.getTime() - i * DAY_MS)))
  );
  const snaps = await db.getAll(...refs);
  return snaps.reduce((sum, snap) => sum + Number(snap.data()?.count ?? 0), 0);
}
