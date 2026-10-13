export type TranslationProvider = "google" | "openai";
export type InputMode = "captions" | "audio";

export interface Settings {
  inputMode: InputMode;
  provider: TranslationProvider;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  targetLanguage: string;
  sttApiKey: string;
  sttModel: string;
  audioChunkSeconds: number;
}

export const DEFAULT_SETTINGS: Settings = {
  inputMode: "captions",
  provider: "google",
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  targetLanguage: "zh-CN",
  sttApiKey: "",
  sttModel: "whisper-large-v3-turbo",
  audioChunkSeconds: 5
};

export function normalizeBaseUrl(value: string): string {
  const url = new URL(value.trim());
  if (!["https:", "http:"].includes(url.protocol)) {
    throw new Error("API 地址必须使用 HTTP 或 HTTPS");
  }
  if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("非本机 API 必须使用 HTTPS");
  }
  return url.toString().replace(/\/+$/, "");
}

export function chatCompletionsUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return normalized.endsWith("/chat/completions")
    ? normalized
    : `${normalized}/chat/completions`;
}

export function originPattern(baseUrl: string): string {
  const url = new URL(normalizeBaseUrl(baseUrl));
  return `${url.protocol}//${url.host}/*`;
}

export async function loadSettings(): Promise<Settings> {
  const local = globalThis.chrome?.storage?.local;
  if (!local?.get) return { ...DEFAULT_SETTINGS };
  const stored = await local.get({ ...DEFAULT_SETTINGS });
  return { ...DEFAULT_SETTINGS, ...stored } as Settings;
}
