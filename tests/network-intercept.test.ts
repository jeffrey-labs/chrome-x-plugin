// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installNetworkIntercept } from "../src/content/network-intercept";
import { CHAT_AUTH_MESSAGE_SOURCE, CHAT_AUTH_MESSAGE_TYPE } from "../src/shared/chatman";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Space metadata intercept", () => {
  it("posts chat auth when live_video_stream status is fetched", async () => {
    const posted: unknown[] = [];
    const originalFetch = vi.fn(async () => ({
      ok: true,
      clone() {
        return this;
      },
      json: async () => ({ chatToken: "chat-token-1", source: "Producer" })
    }));
    const target = {
      fetch: originalFetch as unknown as typeof fetch,
      XMLHttpRequest,
      location: { href: "https://x.com/i/spaces/1YqKDgBQeEqKV" },
      postMessage(message: unknown) {
        posted.push(message);
      }
    };
    const restore = installNetworkIntercept(target);
    await target.fetch("https://x.com/i/api/1.1/live_video_stream/status/28_media");
    await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(1));
    expect(posted[0]).toEqual({
      source: CHAT_AUTH_MESSAGE_SOURCE,
      type: CHAT_AUTH_MESSAGE_TYPE,
      spaceId: "1YqKDgBQeEqKV",
      mediaKey: "28_media",
      chatToken: "chat-token-1",
      endpoint: "",
      accessToken: "",
      startedAt: 0
    });
    restore();
  });

  it("replays Space metadata already present in the performance log", async () => {
    const posted: unknown[] = [];
    const originalFetch = vi.fn(async (url: string) => ({
      ok: true,
      clone() {
        return this;
      },
      json: async () => url.includes("live_video_stream")
        ? { chatToken: "replayed-token" }
        : { data: { audioSpace: { metadata: { rest_id: "1YqKDgBQeEqKV", media_key: "28_media" } } } }
    }));
    const target = {
      fetch: originalFetch as unknown as typeof fetch,
      XMLHttpRequest,
      location: { href: "https://x.com/home" },
      postMessage(message: unknown) {
        posted.push(message);
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      performance: {
        getEntriesByType: () => [
          { name: "https://x.com/i/api/graphql/abc/AudioSpaceById?variables=%7B%7D" },
          { name: "https://x.com/i/api/1.1/live_video_stream/status/28_media" }
        ]
      }
    };
    const restore = installNetworkIntercept(target);
    await vi.waitFor(() => {
      expect(posted.some((message) =>
        typeof message === "object" &&
        message !== null &&
        "chatToken" in message &&
        (message as { chatToken: string }).chatToken === "replayed-token"
      )).toBe(true);
    });
    restore();
  });
});
