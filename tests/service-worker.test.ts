import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/settings";
import type { RuntimeRequest, RuntimeResponse } from "../src/shared/messages";
import { FakeWebSocket } from "./fake-web-socket";

function historyCaption(uuid: string, body: string, username: string, displayName: string): Record<string, unknown> {
  return {
    kind: 1,
    payload: JSON.stringify({
      uuid,
      body: JSON.stringify({
        final: true,
        body,
        username,
        displayName,
        timestamp: 1_001_000,
        uuid
      })
    })
  };
}

type RuntimeListener = (
  message: RuntimeRequest,
  sender: unknown,
  sendResponse: (response: RuntimeResponse) => void
) => boolean;

let runtimeListener: RuntimeListener;
let actionListener: (tab: chrome.tabs.Tab) => Promise<void>;
let chromeMock: typeof chrome;
let localGet: ReturnType<typeof vi.fn>;
let sessionStore: Record<string, unknown>;

beforeEach(async () => {
  vi.resetModules();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  sessionStore = {};
  localGet = vi.fn(async () => ({ ...DEFAULT_SETTINGS }));
  chromeMock = {
    runtime: {
      getManifest: vi.fn(() => ({})),
      onMessage: { addListener: vi.fn((listener) => { runtimeListener = listener; }) },
      onConnect: { addListener: vi.fn() },
      onSuspend: { addListener: vi.fn() },
      sendMessage: vi.fn(async (message: { type?: string }) => {
        if (message.type === "OFFSCREEN_PING") return { ok: true };
        return undefined;
      }),
      openOptionsPage: vi.fn(async () => undefined),
      lastError: undefined
    },
    storage: {
      local: { get: localGet, set: vi.fn(async () => undefined) },
      session: {
        get: vi.fn(async (defaults) => {
          if (typeof defaults === "string") return { [defaults]: sessionStore[defaults] };
          if (Array.isArray(defaults)) {
            return Object.fromEntries(defaults.map((key) => [key, sessionStore[key]]));
          }
          return { ...defaults, ...sessionStore };
        }),
        set: vi.fn(async (values: Record<string, unknown>) => {
          Object.assign(sessionStore, values);
        })
      }
    },
    permissions: {
      contains: vi.fn(async () => true)
    },
    offscreen: {
      hasDocument: vi.fn(async () => false),
      closeDocument: vi.fn(async () => undefined),
      createDocument: vi.fn(async () => undefined),
      Reason: { USER_MEDIA: "USER_MEDIA" }
    },
    tabCapture: {
      getMediaStreamId: vi.fn(async () => "stream-id")
    },
    tabs: {
      sendMessage: vi.fn(async () => ({ ok: true })),
      query: vi.fn(async () => []),
      reload: vi.fn(async () => undefined),
      onRemoved: { addListener: vi.fn() }
    },
    alarms: {
      create: vi.fn(async () => undefined),
      clear: vi.fn(async () => true),
      onAlarm: { addListener: vi.fn() }
    },
    declarativeNetRequest: {
      updateSessionRules: vi.fn(async () => undefined)
    },
    scripting: {
      executeScript: vi.fn(async () => [])
    },
    action: {
      onClicked: { addListener: vi.fn((listener) => { actionListener = listener; }) },
      setBadgeText: vi.fn(async () => undefined),
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setTitle: vi.fn(async () => undefined)
    }
  } as unknown as typeof chrome;
  vi.stubGlobal("chrome", chromeMock);
  await import("../src/background/service-worker");
});

async function send(
  message: RuntimeRequest,
  sender: { tab?: { id?: number } } = {}
): Promise<RuntimeResponse> {
  return new Promise((resolve) => {
    expect(runtimeListener(message, sender, resolve)).toBe(true);
  });
}

describe("service worker", () => {
  it("translates caption requests with Google and returns the parsed text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => [[["你好世界", "Hello world"]]]
    })));
    const response = await send({
      type: "TRANSLATE",
      segment: { id: "caption-1", text: "Hello world", capturedAt: 1 }
    });
    expect(response).toEqual({ ok: true, translation: "你好世界" });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("stores status reported by the offscreen document", async () => {
    const response = await send({
      type: "OFFSCREEN_STATUS",
      active: true,
      paused: false,
      tabId: 42,
      error: ""
    });
    expect(response).toEqual({ ok: true });
    expect(chromeMock.storage.session.set).toHaveBeenCalledWith({
      audioCaptureActive: true,
      audioCapturePaused: false,
      audioCaptureTabId: 42,
      audioCaptureError: ""
    });
  });

  it("translates an STT transcript and forwards it to the originating tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => [[["早上好", "Good morning"]]]
    })));
    const response = await send({
      type: "STT_TRANSCRIPT",
      text: "Good morning",
      tabId: 42,
      startedAt: 100,
      endedAt: 200
    });
    expect(response).toEqual({ ok: true, translation: "早上好" });
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(42, {
      type: "AUDIO_TRANSLATION",
      source: "Good morning",
      translation: "早上好",
      startedAt: 100,
      endedAt: 200
    });
  });

  it("shows the overlay when the action is clicked in captions mode", async () => {
    await actionListener({ id: 7, url: "https://x.com/i/spaces/test" } as chrome.tabs.Tab);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(7, {
      type: "SHOW_OVERLAY"
    });
  });

  it("creates the offscreen document and starts tab capture in audio mode", async () => {
    localGet.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      inputMode: "audio",
      sttApiKey: "gsk_test"
    });
    await actionListener({ id: 7, url: "https://x.com/i/spaces/test" } as chrome.tabs.Tab);
    chromeMock.offscreen.hasDocument = vi.fn(async () => true);
    await actionListener({ id: 8, url: "https://x.com/i/spaces/test" } as chrome.tabs.Tab);
    expect(chromeMock.offscreen.closeDocument).toHaveBeenCalledOnce();
    expect(chromeMock.offscreen.createDocument).toHaveBeenCalled();
    expect(chromeMock.tabCapture.getMediaStreamId).toHaveBeenCalledWith({ targetTabId: 7 });
    expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith({ type: "OFFSCREEN_PING" });
    expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith({
      type: "OFFSCREEN_START",
      streamId: "stream-id",
      tabId: 7,
      sttApiKey: "gsk_test",
      sttModel: DEFAULT_SETTINGS.sttModel,
      audioChunkSeconds: DEFAULT_SETTINGS.audioChunkSeconds
    });
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: "ON" });
  });

  it("retries offscreen ping until the receiving end exists", async () => {
    localGet.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      inputMode: "audio",
      sttApiKey: "gsk_test"
    });
    let pings = 0;
    chromeMock.runtime.sendMessage = vi.fn(async (message: unknown) => {
      const typed = message as { type?: string };
      if (typed.type === "OFFSCREEN_PING") {
        pings += 1;
        if (pings < 3) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { ok: true };
      }
      return undefined;
    }) as typeof chromeMock.runtime.sendMessage;
    await actionListener({ id: 7, url: "https://x.com/i/spaces/test" } as chrome.tabs.Tab);
    expect(pings).toBe(3);
    expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "OFFSCREEN_START",
      tabId: 7
    }));
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: "ON" });
  });

  it("rejects toolbar clicks outside X without starting capture", async () => {
    await actionListener({ id: 7, url: "https://example.com" } as chrome.tabs.Tab);
    expect(chromeMock.tabCapture.getMediaStreamId).not.toHaveBeenCalled();
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: "!" });
  });

  it("polls Chatman history from intercepted auth and forwards translated captions", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("accessChatPublic")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
            access_token: "history-token",
            room_id: "1YqKDgBQeEqKV"
          })
        };
      }
      if (String(url).includes("chatapi/v1/history")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            messages: [historyCaption("cap-9", "Hello everyone", "alice", "Alice")],
            cursor: ""
          })
        };
      }
      return { ok: true, json: async () => [[["大家好", "Hello everyone"]]] };
    }));
    const sender = { tab: { id: 9 } };
    await send({
      type: "SPACE_CHAT_AUTH",
      spaceId: "1YqKDgBQeEqKV",
      mediaKey: "",
      chatToken: "chat-token",
      endpoint: "",
      accessToken: "",
      startedAt: 1_000_000
    }, sender);
    await send({ type: "START_CAPTION_STREAM" }, sender);
    await vi.waitFor(() => {
      expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(9, {
        type: "CAPTION_TRANSLATION",
        source: "Hello everyone",
        translation: "大家好",
        speaker: "Alice @alice",
        clock: "00:00:01"
      });
    });
  });
});
