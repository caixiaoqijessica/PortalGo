const ZHIPU_API_URL =
  "https://open.bigmodel.cn/api/paas/v4/chat/completions";

export type ZhipuMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export function isZhipuConfigured(): boolean {
  return Boolean(process.env.ZHIPU_API_KEY?.trim());
}

export async function zhipuChatCompletion(
  messages: ZhipuMessage[],
  options?: { temperature?: number; jsonMode?: boolean }
): Promise<string> {
  const apiKey = process.env.ZHIPU_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "ZHIPU_API_KEY is not configured. Add it to .env.local and restart the dev server."
    );
  }

  const model = process.env.ZHIPU_MODEL?.trim() || "glm-4-flash";

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options?.temperature ?? 0.3,
  };

  if (options?.jsonMode !== false) {
    body.response_format = { type: "json_object" };
  }

  const response = await fetch(ZHIPU_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  const data = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string; code?: string };
  };

  if (!response.ok) {
    const message =
      data.error?.message ||
      `Zhipu API error (${response.status})`;
    throw new Error(message);
  }

  const content = data.choices?.[0]?.message?.content;
  if (!content?.trim()) {
    throw new Error("Zhipu API returned an empty response.");
  }

  return content;
}

export function parseJsonFromModel(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonText = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(jsonText);
}
