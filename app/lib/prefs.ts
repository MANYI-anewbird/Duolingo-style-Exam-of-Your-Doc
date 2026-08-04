const STREAK_KEY = "lumio-streak-v1";
const XP_KEY = "lumio-xp-v1";
const MUTE_KEY = "lumio-mute-v1";
const DEEPSEEK_API_KEY = "lumio-deepseek-api-key-v1";
const AI_PROVIDER_KEY = "lumio-ai-provider-v1";
const AI_KEYS_KEY = "lumio-ai-keys-v1";
const THEME_KEY = "lumio-theme-v1";

export type AppTheme = "duo" | "bloom";
export type AiProvider = "deepseek" | "openai" | "claude" | "kimi";

export const AI_PROVIDERS: Array<{
  id: AiProvider;
  label: string;
  placeholder: string;
  hint: string;
}> = [
  {
    id: "deepseek",
    label: "DeepSeek",
    placeholder: "sk-…",
    hint: "platform.deepseek.com",
  },
  {
    id: "openai",
    label: "OpenAI",
    placeholder: "sk-…",
    hint: "platform.openai.com",
  },
  {
    id: "claude",
    label: "Claude",
    placeholder: "sk-ant-…",
    hint: "console.anthropic.com",
  },
  {
    id: "kimi",
    label: "Kimi",
    placeholder: "sk-…",
    hint: "platform.moonshot.cn",
  },
];

export type StreakState = {
  count: number;
  lastPracticeDay: string | null; // YYYY-MM-DD local
};

function todayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function yesterdayKey(date = new Date()): string {
  const prev = new Date(date);
  prev.setDate(prev.getDate() - 1);
  return todayKey(prev);
}

export function loadXp(): number {
  try {
    const raw = localStorage.getItem(XP_KEY);
    const value = raw ? Number(raw) : 0;
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  } catch {
    return 0;
  }
}

export function saveXp(xp: number) {
  try {
    localStorage.setItem(XP_KEY, String(Math.max(0, Math.floor(xp))));
  } catch {
    // ignore
  }
}

export function loadMute(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveMute(muted: boolean) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    // ignore
  }
}

export function loadStreak(): StreakState {
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    if (!raw) return { count: 0, lastPracticeDay: null };
    const parsed = JSON.parse(raw) as StreakState;
    const count = Number(parsed.count) || 0;
    const lastPracticeDay =
      typeof parsed.lastPracticeDay === "string" ? parsed.lastPracticeDay : null;
    const today = todayKey();
    const yesterday = yesterdayKey();
    if (lastPracticeDay && lastPracticeDay !== today && lastPracticeDay !== yesterday) {
      return { count: 0, lastPracticeDay };
    }
    return { count: Math.max(0, count), lastPracticeDay };
  } catch {
    return { count: 0, lastPracticeDay: null };
  }
}

export function recordPracticeDay(current: StreakState): StreakState {
  const today = todayKey();
  if (current.lastPracticeDay === today) {
    return current;
  }
  const yesterday = yesterdayKey();
  const next: StreakState =
    current.lastPracticeDay === yesterday
      ? { count: Math.max(1, current.count) + 1, lastPracticeDay: today }
      : { count: 1, lastPracticeDay: today };
  try {
    localStorage.setItem(STREAK_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function displayStreak(current: StreakState): number {
  const today = todayKey();
  const yesterday = yesterdayKey();
  if (!current.lastPracticeDay) return 0;
  if (current.lastPracticeDay === today || current.lastPracticeDay === yesterday) {
    return current.count;
  }
  return 0;
}

function isAiProvider(value: string | null | undefined): value is AiProvider {
  return value === "deepseek" || value === "openai" || value === "claude" || value === "kimi";
}

function readAiKeys(): Partial<Record<AiProvider, string>> {
  try {
    const raw = localStorage.getItem(AI_KEYS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<AiProvider, string>>;
      return parsed && typeof parsed === "object" ? parsed : {};
    }
    const legacy = localStorage.getItem(DEEPSEEK_API_KEY)?.trim();
    if (legacy) {
      const migrated = { deepseek: legacy };
      localStorage.setItem(AI_KEYS_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return {};
  } catch {
    return {};
  }
}

function writeAiKeys(keys: Partial<Record<AiProvider, string>>) {
  try {
    localStorage.setItem(AI_KEYS_KEY, JSON.stringify(keys));
  } catch {
    // ignore
  }
}

export function loadAiProvider(): AiProvider {
  try {
    const raw = localStorage.getItem(AI_PROVIDER_KEY);
    if (isAiProvider(raw)) return raw;
  } catch {
    // ignore
  }
  return "deepseek";
}

export function saveAiProvider(provider: AiProvider) {
  try {
    localStorage.setItem(AI_PROVIDER_KEY, provider);
  } catch {
    // ignore
  }
}

export function loadAiApiKey(provider: AiProvider = loadAiProvider()): string {
  const keys = readAiKeys();
  return (keys[provider] || "").trim();
}

export function saveAiApiKey(provider: AiProvider, key: string) {
  const trimmed = key.trim();
  const keys = readAiKeys();
  if (!trimmed) delete keys[provider];
  else keys[provider] = trimmed;
  writeAiKeys(keys);
  if (provider === "deepseek") {
    try {
      if (!trimmed) localStorage.removeItem(DEEPSEEK_API_KEY);
      else localStorage.setItem(DEEPSEEK_API_KEY, trimmed);
    } catch {
      // ignore
    }
  }
}

export function loadActiveAiApiKey(): string {
  return loadAiApiKey(loadAiProvider());
}

/** @deprecated Use loadActiveAiApiKey / loadAiApiKey */
export function loadDeepSeekApiKey(): string {
  return loadActiveAiApiKey();
}

/** @deprecated Use saveAiApiKey */
export function saveDeepSeekApiKey(key: string) {
  saveAiApiKey("deepseek", key);
  saveAiProvider("deepseek");
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return "••••••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function loadTheme(): AppTheme {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw === "bloom" ? "bloom" : "duo";
  } catch {
    return "duo";
  }
}

export function saveTheme(theme: AppTheme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

export function applyTheme(theme: AppTheme) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-theme", theme);
  const color = theme === "bloom" ? "#f6eee6" : "#eaf7ff";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", color);
}
