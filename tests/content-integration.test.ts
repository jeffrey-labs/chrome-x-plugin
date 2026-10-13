// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://x.com/i/spaces/test-space"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/settings";
import type { ContentMessage, RuntimeRequest, RuntimeResponse } from "../src/shared/messages";

let messageListener: (
  message: ContentMessage,
  sender: unknown,
  sendResponse: (response: unknown) => void
) => boolean;
let sendMessage: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = `
    <div data-testid="sheetDialog">
      <div data-testid="captionContainer">
        <span data-testid="captionText">Hello from the live speaker</span>
      </div>
    </div>`;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  sendMessage = vi.fn((
    request: RuntimeRequest,
    callback?: (response: RuntimeResponse) => void
  ) => {
    if (request.type === "TRANSLATE") {
      callback?.({ ok: true, translation: "来自直播发言者的问候" });
    }
    return Promise.resolve({ ok: true });
  });
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage,
      lastError: undefined,
      onMessage: {
        addListener: vi.fn((listener) => { messageListener = listener; })
      },
      connect: vi.fn(() => ({
        disconnect: vi.fn(),
        onDisconnect: { addListener: vi.fn() }
      }))
    },
    storage: {
      local: {
        get: vi.fn(async () => ({ ...DEFAULT_SETTINGS })),
        set: vi.fn(async () => undefined)
      },
      onChanged: {
        addListener: vi.fn()
      }
    }
  });
  await import("../src/content/index");
});

afterEach(() => {
  messageListener?.({
    type: "AUDIO_CAPTURE_STATE",
    active: true,
    paused: false
  }, {}, vi.fn());
  vi.unstubAllGlobals();
});

describe("content script integration", () => {
  it("requests the caption data stream instead of scraping the caption DOM", async () => {
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "START_CAPTION_STREAM" })
      );
    });
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "TRANSLATE" })
    );
    expect(document.querySelector("#x-spaces-translator-root")).not.toBeNull();
  });

  it("renders a Chatman caption translation in the overlay", () => {
    expect(messageListener({
      type: "CAPTION_TRANSLATION",
      source: "Hello everyone",
      translation: "大家好",
      speaker: "Alice @alice"
    }, {}, vi.fn())).toBe(false);
    expect(document.querySelector("#x-spaces-translator-root")).not.toBeNull();
  });

  it("accepts audio capture state and translated audio messages", () => {
    expect(messageListener({
      type: "AUDIO_CAPTURE_STATE",
      active: true,
      paused: false
    }, {}, vi.fn())).toBe(false);
    expect(messageListener({
      type: "AUDIO_TRANSLATION",
      source: "Good morning",
      translation: "早上好",
      startedAt: 1,
      endedAt: 2
    }, {}, vi.fn())).toBe(false);
  });
});
