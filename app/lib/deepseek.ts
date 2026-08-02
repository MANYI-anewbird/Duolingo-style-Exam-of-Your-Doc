type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

type ChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
};

export type DeepSeekOptions = {
  apiKey?: string;
  temperature?: number;
};

export function getDeepSeekConfig(override?: Pick<DeepSeekOptions, "apiKey">) {
  const apiKey =
    override?.apiKey?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || "";
  const model = process.env.DEEPSEEK_MODEL?.trim() || "deepseek-chat";
  const baseUrl = (process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com").replace(
    /\/$/,
    "",
  );

  if (!apiKey) {
    throw new Error("Add your DeepSeek API key in Profile → Settings");
  }

  return { apiKey, model, baseUrl };
}

export async function deepSeekChat(
  messages: ChatMessage[],
  options?: DeepSeekOptions,
): Promise<string> {
  const { apiKey, model, baseUrl } = getDeepSeekConfig({ apiKey: options?.apiKey });

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: options?.temperature ?? 0.3,
      messages,
    }),
  });

  const data = (await response.json()) as ChatCompletionResponse;
  if (!response.ok) {
    throw new Error(data.error?.message || `DeepSeek request failed (${response.status})`);
  }

  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("DeepSeek returned an empty response");
  }
  return content;
}

export function extractJsonObject<T>(raw: string): T {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || raw).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error("Could not parse JSON from model response");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}
