import type { GenerationProgressEvent, StreamLine } from "./generation-progress";
import type { Itinerary } from "./types";

export type StreamGenerateResult =
  | { ok: true; itinerary: Itinerary; savedToAccount?: boolean }
  | {
      ok: false;
      message: string;
      code?: string;
      retryable?: boolean;
      /** Run reference to quote to support; absent when the request never reached the server. */
      ref?: string;
    };

/** Client-side failure codes (the server never sends these). */
export const CLIENT_ERROR_CODES = {
  NETWORK_ERROR: "NETWORK_ERROR",
  STREAM_INTERRUPTED: "STREAM_INTERRUPTED",
} as const;

export async function streamGenerate(
  videoUrl: string,
  /** Null for visitors in the "email after result" experiment arm who haven't given one yet. */
  email: string | null,
  onProgress: (event: GenerationProgressEvent) => void,
  visitorId?: string
): Promise<StreamGenerateResult> {
  let response: Response;
  try {
    response = await fetch("/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        videoUrl,
        ...(email ? { email } : {}),
        // Lets the server assign (and verify) the browser-side experiment arm.
        ...(visitorId ? { visitorId } : {}),
      }),
    });
  } catch {
    return {
      ok: false,
      message:
        "We couldn't reach PortalGo. Check your connection and try again.",
      code: CLIENT_ERROR_CODES.NETWORK_ERROR,
      retryable: true,
    };
  }

  // Requests refused before the pipeline starts (rate limit, quota, paused…) come back as
  // plain JSON with a 4xx/5xx status, not as a stream.
  if (!response.ok || !response.body) {
    try {
      const data = (await response.json()) as {
        error?: string;
        code?: string;
        retryable?: boolean;
        ref?: string;
      };
      return {
        ok: false,
        message: data.error ?? "Generation failed",
        code: data.code,
        retryable: data.retryable,
        ...(data.ref ? { ref: data.ref } : {}),
      };
    } catch {
      return { ok: false, message: "Generation failed" };
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let itinerary: Itinerary | null = null;
  let savedToAccount: boolean | undefined;
  // Sent first by the server, so it survives a dropped connection.
  let startedRef: string | undefined;
  let streamError: {
    message: string;
    code?: string;
    retryable?: boolean;
    ref?: string;
  } | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        let parsed: StreamLine;
        try {
          parsed = JSON.parse(line) as StreamLine;
        } catch {
          continue;
        }

        if (parsed.type === "started") {
          startedRef = parsed.ref;
        } else if (parsed.type === "progress") {
          onProgress(parsed.event);
        } else if (parsed.type === "complete") {
          itinerary = parsed.itinerary;
          savedToAccount = parsed.savedToAccount;
        } else if (parsed.type === "error") {
          streamError = {
            message: parsed.message,
            code: parsed.code,
            retryable: parsed.retryable,
            ref: parsed.ref ?? startedRef,
          };
        }
      }
    }
  } catch {
    // Connection dropped mid-stream (network change, platform timeout…).
    if (!itinerary && !streamError) {
      return {
        ok: false,
        message:
          "The connection was interrupted while we were working on your video. Please try again.",
        code: CLIENT_ERROR_CODES.STREAM_INTERRUPTED,
        retryable: true,
        ...(startedRef ? { ref: startedRef } : {}),
      };
    }
  }

  if (streamError) {
    return { ok: false, ...streamError };
  }

  if (!itinerary) {
    return {
      ok: false,
      message: "Generation finished without a result",
      code: CLIENT_ERROR_CODES.STREAM_INTERRUPTED,
      retryable: true,
      ...(startedRef ? { ref: startedRef } : {}),
    };
  }

  return { ok: true, itinerary, ...(savedToAccount !== undefined ? { savedToAccount } : {}) };
}
