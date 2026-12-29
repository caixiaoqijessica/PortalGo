import { PipelineError } from "./observability/error-codes";
import {
  countApiCall,
  experimentParam,
  timeRemainingMs,
  type StageId,
} from "./observability/record";
import { fetchWithTimeout } from "./http";
import { aiProvider } from "./ai-provider";

/**
 * Per-attempt LLM timeout; one retry covers 429s and transient 5xx. A long list can take a reasoning model over 45 s.
 * Two attempts must still fit in the run, with time left to look the places up.
 */
const LLM_TIMEOUT_MS = 90_000;
const LLM_MIN_TIMEOUT_MS = 20_000;
const AFTER_LLM_MS = 40_000;

export function llmTimeoutMs(remainingMs: number): number {
  return Math.round(Math.min(LLM_TIMEOUT_MS, Math.max(LLM_MIN_TIMEOUT_MS, (remainingMs - AFTER_LLM_MS) / 2)));
}

export type ZhipuMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/** Is an AI service set up? Zhipu, or any other one (see lib/ai-provider.ts). */
export function isZhipuConfigured(): boolean {
  return aiProvider() !== null;
}

function isRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("访问量过大") ||
    lower.includes("rate limit") ||
    lower.includes("too many")
  );
}

export async function zhipuChatCompletion(
  messages: ZhipuMessage[],
  /** `timeoutMs`: one attempt of this length, for calls outside a run. */
  options?: { temperature?: number; jsonMode?: boolean; stage?: StageId; timeoutMs?: number }
): Promise<string> {
  const stage = options?.stage ?? "extract";
  const provider = aiProvider();
  if (!provider) {
    throw new PipelineError(
      "LLM_NOT_CONFIGURED",
      stage,
      "No AI service is configured. Set AI_API_KEY, AI_BASE_URL and AI_MODEL together, or ZHIPU_API_KEY."
    );
  }

  // The extraction_model experiment swaps the model for extraction calls only; control (and
  // every other call) keeps the provider's model.
  const experimentModel =
    stage === "extract"
      ? experimentParam<string>("extraction_model", "model")
      : undefined;
  const model = experimentModel || provider.model;

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options?.temperature ?? 0.3,
  };

  if (options?.jsonMode !== false) {
    body.response_format = { type: "json_object" };
  }

  countApiCall("zhipu_chat");

  let response: Response;
  try {
    response = await fetchWithTimeout(
      provider.chatUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      {
        timeoutMs: options?.timeoutMs ?? llmTimeoutMs(timeRemainingMs()),
        retries: options?.timeoutMs ? 0 : 1,
        backoffMs: 1500,
        stage,
      }
    );
  } catch (err) {
    throw new PipelineError(
      "LLM_REQUEST_FAILED",
      stage,
      err instanceof Error ? err.message : String(err),
      { cause: err }
    );
  }

  const data = (await response.json().catch(() => ({}))) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string; code?: string } | string;
  };

  if (!response.ok) {
    const message =
      (typeof data.error === "string" ? data.error : data.error?.message) || `AI API error (${response.status})`;
    const code =
      response.status === 429 || isRateLimitMessage(message)
        ? "LLM_RATE_LIMITED"
        : "LLM_REQUEST_FAILED";
    throw new PipelineError(code, stage, `HTTP ${response.status}: ${message}`);
  }

  // Some reasoning models put their thinking in the answer; only what follows it is the answer.
  const content = data.choices?.[0]?.message?.content?.replace(/^\s*<think>[\s\S]*?<\/think>/, "");
  if (!content?.trim()) {
    throw new PipelineError(
      "LLM_REQUEST_FAILED",
      stage,
      "The AI service returned an empty response."
    );
  }

  return content;
}

export function parseJsonFromModel(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(jsonText);
}
