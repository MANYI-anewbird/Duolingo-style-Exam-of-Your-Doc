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

type AnthropicResponse = {
  content?: Array<{ type?: string; text?: string }>;
  error?: { message?: string };
};

export type AiProvider = "deepseek" | "openai" | "claude" | "kimi";

export type AiChatOptions = {
  apiKey?: string;
  provider?: AiProvider;
  temperature?: number;
};

/** @deprecated Prefer AiChatOptions */
export type DeepSeekOptions = AiChatOptions;

type ProviderRuntime = {
  label: string;
  style: "openai" | "anthropic";
  baseUrl: string;
  model: string;
  envKey?: string;
};

function providerRuntime(provider: AiProvider): ProviderRuntime {
  switch (provider) {
    case "openai":
      return {
        label: "OpenAI",
        style: "openai",
        baseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
          /\/$/,
          "",
        ),
        model: process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini",
        envKey: process.env.OPENAI_API_KEY?.trim(),
      };
    case "claude":
      return {
        label: "Claude",
        style: "anthropic",
        baseUrl: (process.env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com").replace(
          /\/$/,
          "",
        ),
        model: process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-4-20250514",
        envKey: process.env.ANTHROPIC_API_KEY?.trim(),
      };
    case "kimi":
      return {
        label: "Kimi",
        style: "openai",
        baseUrl: (process.env.MOONSHOT_BASE_URL?.trim() || "https://api.moonshot.cn/v1").replace(
          /\/$/,
          "",
        ),
        model: process.env.MOONSHOT_MODEL?.trim() || "moonshot-v1-8k",
        envKey:
          process.env.MOONSHOT_API_KEY?.trim() ||
          process.env.KIMI_API_KEY?.trim(),
      };
    case "deepseek":
    default:
      return {
        label: "DeepSeek",
        style: "openai",
        baseUrl: (process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com").replace(
          /\/$/,
          "",
        ),
        model: process.env.DEEPSEEK_MODEL?.trim() || "deepseek-chat",
        envKey: process.env.DEEPSEEK_API_KEY?.trim(),
      };
  }
}

function normalizeProvider(value?: string): AiProvider {
  if (value === "openai" || value === "claude" || value === "kimi" || value === "deepseek") {
    return value;
  }
  return "deepseek";
}

export function getAiConfig(override?: Pick<AiChatOptions, "apiKey" | "provider">) {
  const provider = normalizeProvider(override?.provider);
  const runtime = providerRuntime(provider);
  const apiKey = override?.apiKey?.trim() || runtime.envKey || "";

  if (!apiKey) {
    throw new Error(`Add your ${runtime.label} API key in Profile → Settings`);
  }

  return {
    provider,
    apiKey,
    model: runtime.model,
    baseUrl: runtime.baseUrl,
    style: runtime.style,
    label: runtime.label,
  };
}

/** @deprecated Use getAiConfig */
export function getDeepSeekConfig(override?: Pick<AiChatOptions, "apiKey">) {
  return getAiConfig({ ...override, provider: "deepseek" });
}

export async function aiChat(
  messages: ChatMessage[],
  options?: AiChatOptions,
): Promise<string> {
  const config = getAiConfig(options);

  if (config.style === "anthropic") {
    return anthropicChat(messages, config, options?.temperature ?? 0.3);
  }
  return openAiCompatibleChat(messages, config, options?.temperature ?? 0.3);
}

/** @deprecated Use aiChat */
export async function deepSeekChat(
  messages: ChatMessage[],
  options?: AiChatOptions,
): Promise<string> {
  return aiChat(messages, { ...options, provider: options?.provider || "deepseek" });
}

async function openAiCompatibleChat(
  messages: ChatMessage[],
  config: ReturnType<typeof getAiConfig>,
  temperature: number,
): Promise<string> {
  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      temperature,
      messages,
    }),
  });

  const data = (await response.json()) as ChatCompletionResponse;
  if (!response.ok) {
    throw new Error(
      data.error?.message || `${config.label} request failed (${response.status})`,
    );
  }

  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error(`${config.label} returned an empty response`);
  }
  return content;
}

async function anthropicChat(
  messages: ChatMessage[],
  config: ReturnType<typeof getAiConfig>,
  temperature: number,
): Promise<string> {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  const converted = messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    }));

  const response = await fetch(`${config.baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 4096,
      temperature,
      system: system || undefined,
      messages: converted,
    }),
  });

  const data = (await response.json()) as AnthropicResponse;
  if (!response.ok) {
    throw new Error(
      data.error?.message || `${config.label} request failed (${response.status})`,
    );
  }

  const content = (data.content || [])
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!content) {
    throw new Error(`${config.label} returned an empty response`);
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
