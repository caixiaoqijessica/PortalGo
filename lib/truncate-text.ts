/** Cuts text to `maxLength` with "…", never through the middle of an emoji or flag. */
export function truncateText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  let kept = "";
  for (const { segment } of new Intl.Segmenter().segment(trimmed)) {
    if (kept.length + segment.length > maxLength - 1) break;
    kept += segment;
  }
  return `${kept.trimEnd()}…`;
}
