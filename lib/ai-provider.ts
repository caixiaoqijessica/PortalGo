/**
 * Which AI service the app calls. Server-only.
 *
 * Any OpenAI-compatible service works through AI_API_KEY, AI_BASE_URL and AI_MODEL, which go together. Without
 * AI_API_KEY the app uses Zhipu (ZHIPU_API_KEY). A key is only ever sent to its own service: a half-finished
 * AI_* setup counts as "not configured" instead of falling back to the other one.
 */
const ZHIPU_CHAT_URL = "https://open.bigmodel.cn/api/paas/v4/chat/completions";
/** Tried in order after ZHIPU_VISION_MODEL when one is busy. They exist only at Zhipu. */
const ZHIPU_VISION_MODELS = ["glm-4v", "glm-4.6v", "glm-4.6v-flash", "glm-4v-plus"];

export type AiProvider = {
  apiKey: string;
  chatUrl: string;
  model: string;
  visionModels: string[];
  /** Most images the service takes in one request. */
  maxImages: number;
};

/** Services differ, and refuse a request with too many. 4 is a common limit for self-hosted models. */
const DEFAULT_MAX_IMAGES = 4;
const ZHIPU_MAX_IMAGES = 30;

type Env = Record<string, string | undefined>;

/** `https://host/v1` -> `https://host/v1/chat/completions`. Null unless it is a plain https address. */
function chatUrlFrom(base: string | undefined): string | null {
  if (!base || !URL.canParse(base)) return null;
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}/chat/completions`;
}

export function aiProvider(env: Env = process.env): AiProvider | null {
  const customKey = env.AI_API_KEY?.trim();
  if (customKey) {
    const chatUrl = chatUrlFrom(env.AI_BASE_URL?.trim());
    const model = env.AI_MODEL?.trim();
    if (!chatUrl || !model) return null;
    const maxImages = Number(env.AI_VISION_MAX_IMAGES);
    return {
      apiKey: customKey,
      chatUrl,
      model,
      visionModels: [env.AI_VISION_MODEL?.trim() || model],
      maxImages: Number.isInteger(maxImages) && maxImages > 0 ? maxImages : DEFAULT_MAX_IMAGES,
    };
  }

  const zhipuKey = env.ZHIPU_API_KEY?.trim();
  if (!zhipuKey) return null;
  const vision = env.ZHIPU_VISION_MODEL?.trim() || ZHIPU_VISION_MODELS[0];
  return {
    apiKey: zhipuKey,
    chatUrl: ZHIPU_CHAT_URL,
    model: env.ZHIPU_MODEL?.trim() || "glm-4-flash",
    visionModels: [vision, ...ZHIPU_VISION_MODELS.filter((m) => m !== vision)],
    maxImages: ZHIPU_MAX_IMAGES,
  };
}
