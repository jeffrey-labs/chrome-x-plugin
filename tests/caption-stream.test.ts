import { describe, expect, it, vi } from "vitest";
import { CaptionStreamClient } from "../src/background/caption-stream";
import { captionsToSrt, type ChatmanCaption } from "../src/shared/chatman";
import { FakeWebSocket } from "./fake-web-socket";

function historyMessage(options: {
  uuid: string;
  body: string;
  final?: boolean;
  username?: string;
  timestamp: number;
  kind?: number;
}): Record<string, unknown> {
  return {
    kind: options.kind ?? 1,
    payload: JSON.stringify({
      uuid: options.uuid,
      body: JSON.stringify({
        final: options.final ?? true,
        body: options.body,
        username: options.username,
        timestamp: options.timestamp,
        uuid: options.uuid
      })
    })
  };
}

describe("caption history poller", () => {
  it("grabs a token, exchanges the endpoint, polls history, and emits SRT cues", async () => {
    const startedAt = 1_000_000;
    const captions: ChatmanCaption[] = [];
    const pages = [
      {
        messages: [
          historyMessage({ uuid: "skip", body: "Hel", final: false, timestamp: startedAt + 500, username: "alice" }),
          { kind: 2, payload: "{}" },
          historyMessage({
            uuid: "a",
            body: "Hello",
            username: "alice",
            timestamp: startedAt + 1000
          })
        ],
        cursor: "page-2"
      },
      {
        messages: [
          historyMessage({
            uuid: "a",
            body: "Hello",
            username: "alice",
            timestamp: startedAt + 1000
          }),
          historyMessage({
            uuid: "b",
            body: "World",
            username: "bob",
            timestamp: startedAt + 4500
          })
        ],
        cursor: ""
      }
    ];
    const fetchImpl = vi.fn(async (url: string) => {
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
      const page = pages.shift() ?? { messages: [], cursor: "" };
      return {
        ok: true,
        status: 200,
        json: async () => page
      };
    });
    const client = new CaptionStreamClient({
      fetch: fetchImpl as unknown as typeof fetch,
      onCaption: (caption) => captions.push(caption),
      onState: () => undefined,
      pollDelayMs: 60_000
    });

    await client.connect({
      spaceId: "1YqKDgBQeEqKV",
      mediaKey: "",
      chatToken: "chat-token",
      endpoint: "",
      accessToken: "",
      startedAt
    });
    client.stop();

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://proxsee.pscp.tv/api/v2/accessChatPublic",
      expect.objectContaining({
        body: JSON.stringify({ chat_token: "chat-token" })
      })
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv/chatapi/v1/history",
      expect.objectContaining({
        body: JSON.stringify({
          room: "1YqKDgBQeEqKV",
          access_token: "history-token",
          cursor: ""
        })
      })
    );
    expect(captions.map((caption) => caption.id)).toEqual(["a", "b"]);
    expect(captionsToSrt(captions)).toContain("00:00:01,000 --> 00:00:04,500");
    expect(captionsToSrt(captions)).toContain("alice: Hello");
    expect(captionsToSrt(captions)).toContain("bob: World");
  });

  it("joins chatnow and emits live final captions", async () => {
    FakeWebSocket.instances = [];
    const captions: ChatmanCaption[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes("accessChatPublic")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            endpoint: "https://prod-chatman-ancillary-ap-northeast-1.pscp.tv",
            access_token: "live-token",
            room_id: "1YqKDgBQeEqKV"
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [], cursor: "" })
      };
    });
    const client = new CaptionStreamClient({
      fetch: fetchImpl as unknown as typeof fetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
      onCaption: (caption) => captions.push(caption),
      onState: () => undefined,
      pollDelayMs: 60_000
    });

    await client.connect({
      spaceId: "1YqKDgBQeEqKV",
      mediaKey: "",
      chatToken: "chat-token",
      endpoint: "",
      accessToken: "",
      startedAt: 1_000_000
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    const socket = FakeWebSocket.instances[0];
    expect(socket.url).toBe("wss://prod-chatman-ancillary-ap-northeast-1.pscp.tv/chatapi/v1/chatnow");
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2));
    expect(JSON.parse(socket.sent[0])).toEqual({
      payload: JSON.stringify({ access_token: "live-token" }),
      kind: 3
    });
    socket.emitCaption({
      uuid: "live-9",
      final: true,
      body: "From the wire",
      username: "cara",
      timestamp: 1_002_000
    });
    expect(captions.map((caption) => caption.text)).toEqual(["From the wire"]);
    client.stop();
  });
});
