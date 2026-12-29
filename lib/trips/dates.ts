/** Trip dates in words. Pure and client-safe. */

/** "3 May – 6 May 2027", "3 May 2027", "4 days", or null when nothing is known. */
export function tripDates(startDate: string | null, dayCount: number | null, locale?: string): string | null {
  const length = dayCount ? `${dayCount} day${dayCount === 1 ? "" : "s"}` : null;
  if (!startDate) return length;
  const [year, month, day] = startDate.split("-").map(Number);
  // Local calendar dates, so the day shown is the day picked in every time zone.
  const first = new Date(year, month - 1, day);
  const show = (date: Date, withYear: boolean) =>
    date.toLocaleDateString(locale, { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) });
  if (!dayCount || dayCount === 1) return show(first, true);
  const last = new Date(year, month - 1, day + dayCount - 1);
  return `${show(first, first.getFullYear() !== last.getFullYear())} – ${show(last, true)}`;
}
