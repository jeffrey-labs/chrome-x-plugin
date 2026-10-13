import { describe, expect, it, vi } from "vitest";
import {
  ACCESS_CHAT_URLS,
  accessChatPublic,
  canConnectChat,
  captionsToSrt,
  chatHistoryUrl,
  dedupeCaptions,
  extractSpaceChatAuth,
  formatCaptionClock,
  formatChatmanSpeaker,
  getChatHistory,
  isSpaceMetadataUrl,
  parseChatmanCaption,
  spaceIdFromDocument,
  spaceIdFromUrl
} from "../src/shared/chatman";

function historyMessage(options: {
  uuid?: string;
  body?: string;
  final?: boolean;
  username?: string;
  displayName?: string;
  timestamp?: number;
  kind?: number;
}): Record<string, unknown> {
  return {
    kind: options.kind ?? 1,
    payload: JSON.stringify({
      uuid: options.uuid ?? "",
      body: JSON.stringify({
        final: options.final ?? true,
        body: options.body ?? "",
        username: options.username,
        displayName: options.displayName,
        timestamp: options.timestamp ?? 0,
        uuid: options.uuid
      })
    })
  };
}

describe("chatman metadata", () => {
  it("recognizes Space metadata URLs and page ids", () => {
    expect(isSpaceMetadataUrl("https://x.com/i/api/graphql/abc/AudioSpaceById")).toBe(true);
    expect(isSpaceMetadataUrl("https://x.com/i/api/1.1/live_video_stream/status/media-key")).toBe(true);
    expect(isSpaceMetadataUrl("https://x.com/i/api/1.1/statuses/show.json")).toBe(false);
    expect(spaceIdFromUrl("https://x.com/i/spaces/1YqKDgBQeEqKV?s=20")).toBe("1YqKDgBQeEqKV");
  });

  it("reads a Space id from Home dock links", () => {
    const root = {
      querySelectorAll: () => [{
        getAttribute: () => "/i/spaces/1YqKDgBQeEqKV"
      }]
    } as unknown as ParentNode;
    expect(spaceIdFromDocument(root, "https://x.com/home")).toBe("1YqKDgBQeEqKV");
  });

  it("extracts rest_id and chat token from AudioSpaceById plus live stream status", () => {
    const fromSpace = extractSpaceChatAuth({
      data: {
        audioSpace: {
          metadata: {
            rest_id: "1YqKDgBQeEqKV",
            media_key: "28_media",
            started_at: 1_700_000_000_000
          }
        }
      }
    }, "https://x.com/i/api/graphql/abc/AudioSpaceById");
    expect(fromSpace).toEqual(expect.objectContaining({
      spaceId: "1YqKDgBQeEqKV",
      mediaKey: "28_media",
      startedAt: 1_700_000_000_000
    }));

    const fromStatus = extractSpaceChatAuth(
      { chatToken: "chat-token-1", source: "Producer" },
      "https://x.com/i/api/1.1/live_video_stream/status/28_media",
      "https://x.com/i/spaces/1YqKDgBQeEqKV"
    );
    expect(fromStatus).toEqual(expect.objectContaining({
      spaceId: "1YqKDgBQeEqKV",
      chatToken: "chat-token-1"
    }));
    expect(canConnectChat(fromStatus ?? {})).toBe(true);

    const fromHome = extractSpaceChatAuth(
      { chatToken: "chat-token-home" },
      "https://x.com/i/api/1.1/live_video_stream/status/28_media",
      "https://x.com/home"
    );
    expect(fromHome).toEqual(expect.objectContaining({
      chatToken: "chat-token-home",
      mediaKey: "28_media"
    }));
    expect(canConnectChat(fromHome ?? {})).toBe(true);
  });

  it("keeps Chatman endpoint and access token when they already appear in metadata", () => {
    expect(extractSpaceChatAuth({
      endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
      access_token: "ws-token"
    })).toEqual(expect.objectContaining({
      endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
      accessToken: "ws-token"
    }));
  });
});

describe("chatman captions", () => {
  it("parses a final caption using the twspace-crawler extractor rules", () => {
    const caption = parseChatmanCaption(historyMessage({
      uuid: "cap-1",
      timestamp: 100,
      body: "Hello everyone",
      username: "alice",
      displayName: "Alice"
    }));
    expect(caption).toEqual({
      id: "cap-1",
      text: "Hello everyone",
      username: "alice",
      displayName: "Alice",
      timestamp: 100,
      offsetMs: 0
    });
    expect(formatChatmanSpeaker(caption!)).toBe("Alice @alice");
  });

  it("filters control frames, missing uuid, and non-final lines", () => {
    expect(parseChatmanCaption(historyMessage({ kind: 2, uuid: "ctrl", body: "nope" }))).toBeNull();
    expect(parseChatmanCaption(historyMessage({ uuid: "", body: "no uuid" }))).toBeNull();
    expect(parseChatmanCaption(historyMessage({
      uuid: "partial",
      final: false,
      body: "Hel"
    }))).toBeNull();
  });

  it("accepts a uuid on the inner caption body used by live chatnow frames", () => {
    const caption = parseChatmanCaption({
      kind: 1,
      payload: JSON.stringify({
        body: JSON.stringify({
          final: true,
          body: "Live caption",
          uuid: "live-1",
          timestamp: 50,
          username: "bob"
        })
      })
    });
    expect(caption).toEqual(expect.objectContaining({
      id: "live-1",
      text: "Live caption",
      username: "bob"
    }));
  });

  it("builds a timeline clock and SRT from final captions", () => {
    const startedAt = 1_000_000;
    const captions = dedupeCaptions([
      parseChatmanCaption(historyMessage({
        uuid: "a",
        body: "Hello",
        username: "alice",
        timestamp: startedAt + 1000
      }), startedAt)!,
      parseChatmanCaption(historyMessage({
        uuid: "a",
        body: "Hello",
        username: "alice",
        timestamp: startedAt + 1000
      }), startedAt)!,
      parseChatmanCaption(historyMessage({
        uuid: "b",
        body: "World",
        username: "bob",
        timestamp: startedAt + 4500
      }), startedAt)!
    ]);
    expect(captions).toHaveLength(2);
    expect(formatCaptionClock(captions[0].offsetMs)).toBe("00:00:01");
    expect(captionsToSrt(captions)).toContain("00:00:01,000 --> 00:00:04,500");
    expect(captionsToSrt(captions)).toContain("alice: Hello");
    expect(captionsToSrt(captions)).toContain("bob: World");
  });
});

describe("chatman handshake", () => {
  it("builds the history URL used by twspace-crawler", () => {
    expect(chatHistoryUrl("https://prod-chatman-ancillary-ap-northeast-1.pscp.tv"))
      .toBe("https://prod-chatman-ancillary-ap-northeast-1.pscp.tv/chatapi/v1/history");
  });

  it("polls chat history with room, access token, and cursor", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        messages: [historyMessage({ uuid: "cap-1", body: "Hello", final: true })],
        cursor: "next-page"
      })
    }));
    await expect(getChatHistory(
      "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
      "1YqKDgBQeEqKV",
      "ws-token",
      "",
      fetchImpl as unknown as typeof fetch
    )).resolves.toEqual({
      messages: [expect.objectContaining({ kind: 1 })],
      cursor: "next-page",
      done: false
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv/chatapi/v1/history",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          room: "1YqKDgBQeEqKV",
          access_token: "ws-token",
          cursor: ""
        })
      })
    );
  });

  it("requests accessChatPublic and falls back to the CF endpoint", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === ACCESS_CHAT_URLS[0]) throw new Error("network");
      return {
        ok: true,
        json: async () => ({
          endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
          access_token: "ws-token",
          room_id: "1YqKDgBQeEqKV"
        })
      };
    });
    await expect(accessChatPublic("chat-token", fetchImpl as unknown as typeof fetch))
      .resolves.toEqual({
        endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
        access_token: "ws-token",
        room_id: "1YqKDgBQeEqKV"
      });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenLastCalledWith(
      ACCESS_CHAT_URLS[1],
      expect.objectContaining({
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_token: "chat-token" })
      })
    );
  });

  it("keeps replay endpoint fields from accessChatPublic", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
        access_token: "live-token",
        replay_endpoint: "https://prod-chatman-replay-ap-northeast-1.pscp.tv",
        replay_access_token: "replay-token",
        room_id: "1YqKDgBQeEqKV"
      })
    }));
    await expect(accessChatPublic("chat-token", fetchImpl as unknown as typeof fetch))
      .resolves.toEqual({
        endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
        access_token: "live-token",
        room_id: "1YqKDgBQeEqKV",
        replayEndpoint: "https://prod-chatman-replay-ap-northeast-1.pscp.tv",
        replayAccessToken: "replay-token"
      });
  });
});
