export function parseVtt(content: string): string {
  const lines = content.split(/\r?\n/);
  const textLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === "WEBVTT") continue;
    if (/^\d+$/.test(trimmed)) continue;
    if (/^\d{2}:\d{2}/.test(trimmed)) continue;
    if (trimmed.startsWith("NOTE")) continue;
    textLines.push(trimmed.replace(/<[^>]+>/g, ""));
  }

  return dedupeAdjacent(textLines.join(" "));
}

export function parseJson3(content: string): string {
  try {
    const data = JSON.parse(content) as {
      events?: { segs?: { utf8?: string }[] }[];
    };
    const parts: string[] = [];
    for (const event of data.events ?? []) {
      for (const seg of event.segs ?? []) {
        if (seg.utf8) parts.push(seg.utf8);
      }
    }
    return dedupeAdjacent(parts.join("").replace(/\n/g, " ").trim());
  } catch {
    return "";
  }
}

export function parseSubtitleContent(
  content: string,
  ext: string
): string {
  const lower = ext.toLowerCase();
  if (lower === "vtt" || lower === "srv1" || lower === "srv2" || lower === "srv3") {
    return parseVtt(content);
  }
  if (lower === "json3") {
    return parseJson3(content);
  }
  return content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function dedupeAdjacent(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
