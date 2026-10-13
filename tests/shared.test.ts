import { afterEach, describe, expect, it, vi } from "vitest";
import * as messages from "../src/shared/messages";
import { isRuntimeRequest } from "../src/shared/messages";
import { googleTranslateUrl, parseGoogleTranslation } from "../src/shared/google";
import { parseTranslationResponse } from "../src/shared/openai";
import {
  chatCompletionsUrl,
  loadSettings,
  normalizeBaseUrl,
  originPattern
} from "../src/shared/settings";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shared protocol", () => {
  it("serializes translation tasks and continues after a rejection", async () => {
    const Queue = (
      messages as typeof messages & {
        SerialTaskQueue?: new () => {
          enqueue<T>(task: () => Promise<T>): Promise<T>;
        };
      }
    ).SerialTaskQueue;
    expect(Queue).toBeDefined();
    if (!Queue) throw new Error("SerialTaskQueue is missing");
    const queue = new Queue();
    const order: string[] = [];
    const first = queue.enqueue(async () => {
      order.push("first:start");
      await Promise.resolve();
      order.push("first:end");
      throw new Error("failed");
    });
    const second = queue.enqueue(async () => {
      order.push("second");
      return "ok";
    });
    await expect(first).rejects.toThrow("failed");
    await expect(second).resolves.toBe("ok");
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  it("bounds pending audio transcription chunks", () => {
    const canQueueAudioChunk = (
      messages as typeof messages & {
        canQueueAudioChunk?: (pending: number, limit?: number) => boolean;
      }
    ).canQueueAudioChunk;
    expect(canQueueAudioChunk?.(0)).toBe(true);
    expect(canQueueAudioChunk?.(2)).toBe(true);
    expect(canQueueAudioChunk?.(3)).toBe(false);
    expect(canQueueAudioChunk?.(1, 1)).toBe(false);
  });

  it("recognizes development page reload messages", () => {
    const isDevReloadMessage = (
      messages as typeof messages & {
        isDevReloadMessage?: (value: unknown) => boolean;
      }
    ).isDevReloadMessage;
    expect(isDevReloadMessage?.({ type: "DEV_RELOAD_PAGE" })).toBe(true);
    expect(isDevReloadMessage?.({ type: "DEV_RELOAD" })).toBe(false);
  });

  it("reports a synchronously invalidated extension context without throwing", () => {
    const tryExtensionCall = (
      messages as typeof messages & {
        tryExtensionCall?: (call: () => void, onError: (message: string) => void) => boolean;
      }
    ).tryExtensionCall;
    let reported = "";
    expect(tryExtensionCall?.(
      () => { throw new Error("Extension context invalidated."); },
      (message) => { reported = message; }
    )).toBe(false);
    expect(reported).toBe("Extension context invalidated.");
  });

  it("recognizes an invalidated extension context from errors or messages", () => {
    const isInvalidatedContext = (
      messages as typeof messages & {
        isInvalidatedContext?: (error: unknown) => boolean;
      }
    ).isInvalidatedContext;
    expect(isInvalidatedContext?.(new Error("Extension context invalidated."))).toBe(true);
    expect(isInvalidatedContext?.("Extension context invalidated.")).toBe(true);
    expect(isInvalidatedContext?.(new Error("Could not establish connection."))).toBe(false);
  });

  it("validates translation messages", () => {
    expect(isRuntimeRequest({
      type: "TRANSLATE",
      segment: { id: "1", text: "hello", capturedAt: 1 }
    })).toBe(true);
    expect(isRuntimeRequest({ type: "TRANSLATE", segment: { text: "hello" } })).toBe(false);
    expect(isRuntimeRequest({ type: "START_AUDIO_CAPTURE", tabId: 42 })).toBe(true);
    expect(isRuntimeRequest({ type: "STT_TRANSCRIPT", text: "hello", tabId: 42 })).toBe(true);
    expect(isRuntimeRequest({ type: "PAUSE_AUDIO_CAPTURE" })).toBe(true);
    expect(isRuntimeRequest({ type: "RESUME_AUDIO_CAPTURE" })).toBe(true);
    expect(isRuntimeRequest({ type: "START_CAPTION_STREAM" })).toBe(true);
    expect(isRuntimeRequest({ type: "STOP_CAPTION_STREAM" })).toBe(true);
    expect(isRuntimeRequest({
      type: "SPACE_CHAT_AUTH",
      spaceId: "1Yq",
      mediaKey: "",
      chatToken: "tok",
      endpoint: "",
      accessToken: ""
    })).toBe(true);
    expect(isRuntimeRequest({
      type: "SPACE_CAPTION",
      id: "cap-1",
      text: "Hello",
      username: "alice",
      displayName: "Alice",
      timestamp: 1
    })).toBe(true);
    expect(isRuntimeRequest({
      type: "OFFSCREEN_STATUS",
      active: true,
      paused: false,
      tabId: 42,
      error: ""
    })).toBe(true);
    expect(isRuntimeRequest({ type: "START_AUDIO_CAPTURE" })).toBe(false);
  });

  it("parses OpenAI compatible responses", () => {
    expect(parseTranslationResponse({
      choices: [{ message: { content: "  你好  " } }]
    })).toBe("你好");
    expect(() => parseTranslationResponse({ choices: [] })).toThrow("无法识别");
  });

  it("builds and parses Google Translate requests", () => {
    const url = new URL(googleTranslateUrl("hello world"));
    expect(url.hostname).toBe("translate.googleapis.com");
    expect(url.searchParams.get("q")).toBe("hello world");
    expect(url.searchParams.get("sl")).toBe("auto");
    expect(url.searchParams.get("tl")).toBe("zh-CN");
    expect(parseGoogleTranslation([[["你好", "hello"], ["世界", "world"]]])).toBe("你好世界");
    expect(() => parseGoogleTranslation({})).toThrow("无法识别");
  });

  it("retries until a receiving end exists", async () => {
    const sendUntilConnected = (
      messages as typeof messages & {
        sendUntilConnected?: <T>(send: () => Promise<T>, attempts?: number, delayMs?: number) => Promise<T>;
      }
    ).sendUntilConnected;
    if (!sendUntilConnected) throw new Error("sendUntilConnected is missing");
    let attempts = 0;
    const result = await sendUntilConnected(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("Could not establish connection. Receiving end does not exist.");
      return "ready";
    }, 5, 0);
    expect(result).toBe("ready");
    expect(attempts).toBe(3);
  });

  it("does not retry unrelated messaging errors", async () => {
    const sendUntilConnected = (
      messages as typeof messages & {
        sendUntilConnected?: <T>(send: () => Promise<T>, attempts?: number, delayMs?: number) => Promise<T>;
      }
    ).sendUntilConnected;
    if (!sendUntilConnected) throw new Error("sendUntilConnected is missing");
    let attempts = 0;
    await expect(sendUntilConnected(async () => {
      attempts += 1;
      throw new Error("No tab with id: 7");
    }, 5, 0)).rejects.toThrow("No tab with id: 7");
    expect(attempts).toBe(1);
  });

  it("returns defaults when chrome.storage.local is unavailable", async () => {
    vi.stubGlobal("chrome", {});
    await expect(loadSettings()).resolves.toEqual(expect.objectContaining({
      provider: "google",
      targetLanguage: "zh-CN",
      sttApiKey: ""
    }));
  });

  it("loads defaults and overlays stored settings", async () => {
    const get = vi.fn(async (defaults: Record<string, unknown>) => ({
      ...defaults,
      inputMode: "audio",
      audioChunkSeconds: 8
    }));
    vi.stubGlobal("chrome", { storage: { local: { get } } });
    const settings = await loadSettings();
    expect(settings.inputMode).toBe("audio");
    expect(settings.audioChunkSeconds).toBe(8);
    expect(settings.provider).toBe("google");
    expect(settings.targetLanguage).toBe("zh-CN");
  });

  it("normalizes API URLs and derives permissions", () => {
    expect(normalizeBaseUrl("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
    expect(chatCompletionsUrl("https://api.openai.com/v1"))
      .toBe("https://api.openai.com/v1/chat/completions");
    expect(originPattern("https://example.com/v1")).toBe("https://example.com/*");
    expect(() => normalizeBaseUrl("http://example.com/v1")).toThrow("HTTPS");
  });
});
