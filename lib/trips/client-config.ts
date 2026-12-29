/**
 * What the browser knows about trips. `process.env.NEXT_PUBLIC_*` is replaced at build time only when
 * written out in full.
 */
const LINKED_VALUES = new Set(["1", "true", "yes", "on"]);

/**
 * Should the site link to trips? Not while they are off, and not in "preview", when the pages work
 * but only people given the address find them. The server decides whether they work at all
 * (lib/trips/config.ts).
 */
export function tripsLinked(flag: string | undefined = process.env.NEXT_PUBLIC_TRIPS_ENABLED): boolean {
  return LINKED_VALUES.has((flag ?? "").trim().toLowerCase());
}
