// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/settings";

type OffscreenMessage =
  | {
    type: "OFFSCREEN_START";
    streamId: string;
    tabId: number;
    sttApiKey: string;
    sttModel: string;
    audioChunkSeconds: number;
  }
  | { type: "OFFSCREEN_STOP" }
  | { type: "OFFSCREEN_PAUSE" }
  | { type: "OFFSCREEN_RESUME" }
  | { type: "OFFSCREEN_PING" };

let listener: (
  message: OffscreenMessage,
  sender?: unknown,
  sendResponse?: (response: unknown) => void
) => boolean;
let sendMessage: ReturnType<typeof vi.fn>;
let getUserMedia: ReturnType<typeof vi.fn>;
let stopTrack: ReturnType<typeof vi.fn>;
let closeAudioContext: ReturnType<typeof vi.fn>;

class FakeMediaRecorder {
  static isTypeSupported(): boolean {
    return true;
  }

  state: RecordingState = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;

  start(): void {
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
    this.onstop?.();
  }
}

beforeEach(async () => {
  vi.resetModules();
  sendMessage = vi.fn(async () => ({ ok: true }));
  stopTrack = vi.fn();
  closeAudioContext = vi.fn(async () => undefined);
  getUserMedia = vi.fn(async () => ({
    getTracks: () => [{ stop: stopTrack }]
  }));
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia }
  });
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("AudioContext", class {
    destination = {};
    createMediaStreamSource() {
      return { connect: vi.fn() };
    }
    resume = vi.fn(async () => undefined);
    close = closeAudioContext;
  });
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: vi.fn((registered) => { listener = registered; })
      }
    }
  });
  await import("../src/offscreen/index");
});

describe("offscreen audio lifecycle", () => {
  it("answers ping so the service worker can wait until the listener is ready", () => {
    const sendResponse = vi.fn();
    expect(listener({ type: "OFFSCREEN_PING" }, undefined, sendResponse)).toBe(false);
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
  });

  it("starts without chrome.storage by using settings from the start message", async () => {
    expect(listener({
      type: "OFFSCREEN_START",
      streamId: "stream-id",
      tabId: 42,
      sttApiKey: "test-key",
      sttModel: DEFAULT_SETTINGS.sttModel,
      audioChunkSeconds: 5
    })).toBe(false);
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "OFFSCREEN_STATUS",
        active: true,
        paused: false,
        tabId: 42
      }));
    });
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({
      audio: expect.objectContaining({
        mandatory: expect.objectContaining({
          chromeMediaSource: "tab",
          chromeMediaSourceId: "stream-id"
        })
      })
    }));

    listener({ type: "OFFSCREEN_PAUSE" });
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "OFFSCREEN_STATUS",
        active: true,
        paused: true
      }));
    });

    listener({ type: "OFFSCREEN_RESUME" });
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "OFFSCREEN_STATUS",
        active: true,
        paused: false
      }));
    });

    listener({ type: "OFFSCREEN_STOP" });
    await vi.waitFor(() => {
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(closeAudioContext).toHaveBeenCalledOnce();
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: "OFFSCREEN_STATUS",
        active: false,
        tabId: null
      }));
    });
  });
});
