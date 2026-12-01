/**
 * Anonymous visitor id: a random UUID kept in this browser's localStorage. It is not derived
 * from anything personal, is never sent to analytics, and only reaches our server, which stores
 * it as an HMAC hash. Used to keep experiment assignment sticky before we know the user's email.
 */
import { v4 as uuidv4 } from "uuid";

const STORAGE_KEY = "portalgo_vid";

const VISITOR_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isVisitorId(value: unknown): value is string {
  return typeof value === "string" && VISITOR_ID_RE.test(value);
}

let memoryId: string | null = null;

/** Browser only. Falls back to an in-memory id when storage is blocked. */
export function getVisitorId(): string {
  if (memoryId) return memoryId;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isVisitorId(stored)) {
      memoryId = stored;
      return stored;
    }
    const fresh = uuidv4();
    localStorage.setItem(STORAGE_KEY, fresh);
    memoryId = fresh;
    return fresh;
  } catch {
    memoryId = uuidv4();
    return memoryId;
  }
}
