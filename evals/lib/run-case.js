/**
 * Runs ONE golden-set case through the real extraction step (`extractPlacesFromVideo`).
 *
 *  - offline: the model's answer is replayed from the case file; the network is blocked. This
 *    exercises everything AFTER the model (parsing, the hallucination filter, de-duplication,
 *    confidence cut-off, error handling) and is deterministic, so it runs in CI.
 *  - live: the real model is called (needs ZHIPU_API_KEY or the AI_* settings). Use it to compare models or prompts on
 *    the SAME source text before putting a change in front of users. Costs money; never in CI.
 *
 * Input is stored source text, not a live video, so results don't depend on TikTok, Instagram
 * or YouTube being reachable.
 */
const path = require("node:path");
const { OUT } = require("../../tests/helpers/paths");

const EXTRACT = path.join(OUT, "lib/extract-places.js");

function contextFor(c) {
  return {
    videoUrl: c.videoUrl ?? "https://example.invalid/golden-set",
    platform: c.platform ?? "unknown",
    sourceText: c.sourceText,
    contentRichness: c.contentRichness ?? "rich",
    hasOnScreenText: Boolean(c.hasOnScreenText),
    onScreenText: c.hasOnScreenText ? c.onScreenText : undefined,
  };
}

function replayContent(c) {
  if (typeof c.modelOutputRaw === "string") return c.modelOutputRaw;
  if (c.modelOutput !== undefined) return JSON.stringify(c.modelOutput);
  return null;
}

/** Temporarily replace the network and AI key; always restores them. */
async function withEnvironment({ stubContent, capture }, fn) {
  const realFetch = global.fetch;
  const realKey = process.env.ZHIPU_API_KEY;
  const realCustomKey = process.env.AI_API_KEY;

  if (stubContent !== undefined) {
    process.env.ZHIPU_API_KEY = "eval-offline";
    delete process.env.AI_API_KEY;
    global.fetch = async (url) => {
      if (!String(url).includes("/chat/completions")) {
        throw new Error(`golden-set eval must not use the network (tried ${url})`);
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: stubContent } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };
  } else if (capture) {
    // Live: pass through, but remember what the model said so it can be recorded.
    global.fetch = async (url, init) => {
      const response = await realFetch(url, init);
      if (String(url).includes("/chat/completions")) {
        try {
          const data = await response.clone().json();
          capture.content = data?.choices?.[0]?.message?.content ?? null;
        } catch {
          // Not JSON (an error page): nothing to record.
        }
      }
      return response;
    };
  }

  try {
    return await fn();
  } finally {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.ZHIPU_API_KEY;
    else process.env.ZHIPU_API_KEY = realKey;
    if (realCustomKey !== undefined) process.env.AI_API_KEY = realCustomKey;
  }
}

/**
 * @returns {{ returned: string[], errorCode: string|null, recorded: string|null, note?: string }}
 */
async function runCase(c, { live = false } = {}) {
  const { extractPlacesFromVideo } = require(EXTRACT);
  const capture = { content: null };

  let stubContent;
  if (!live) {
    stubContent = replayContent(c);
    // Cases that never reach the model (e.g. not enough source text) need no recorded answer.
    if (stubContent === null && !c.expectError) {
      return { returned: [], errorCode: "NO_RECORDED_OUTPUT", recorded: null, note: "case has no modelOutput" };
    }
    if (stubContent === null) stubContent = "";
  }

  try {
    const result = await withEnvironment(
      live ? { capture } : { stubContent },
      () => extractPlacesFromVideo(contextFor(c), "places")
    );
    return {
      returned: result.places.map((p) => p.name),
      errorCode: null,
      recorded: capture.content,
    };
  } catch (err) {
    return {
      returned: [],
      errorCode: err && err.code ? err.code : "UNEXPECTED_ERROR",
      recorded: capture.content,
      note: err && err.code ? undefined : String(err && err.message),
    };
  }
}

module.exports = { runCase, contextFor };
