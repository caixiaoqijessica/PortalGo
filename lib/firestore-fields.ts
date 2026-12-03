/**
 * The one place that decides how an atomic counter increment is expressed, so the code that
 * increments doesn't need to know whether it is talking to real Firestore or the demo's in-memory
 * stand-in (which understands the `{ __inc: n }` marker).
 */
import { FieldValue } from "firebase-admin/firestore";
import { isDemoMode } from "./demo/mode";

export function increment(n: number): FieldValue {
  return isDemoMode() ? ({ __inc: n } as unknown as FieldValue) : FieldValue.increment(n);
}
