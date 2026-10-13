export const CHAT_AUTH_MESSAGE_SOURCE = "x-spaces-translator";
export const CHAT_AUTH_MESSAGE_TYPE = "SPACE_CHAT_AUTH";
export const CHAT_AUTH_REQUEST_TYPE = "REQUEST_SPACE_AUTH";
export const CHAT_CAPTION_MESSAGE_TYPE = "SPACE_CAPTION";

export const ACCESS_CHAT_URLS = [
  "https://proxsee.pscp.tv/api/v2/accessChatPublic",
  "https://proxsee-cf.pscp.tv/api/v2/accessChatPublic"
] as const;

export const MessageKind = {
  CHAT: 1,
  CONTROL: 2,
  AUTH: 3
} as const;

export interface SpaceChatAuth {
  spaceId: string;
  mediaKey: string;
  chatToken: string;
  endpoint: string;
  accessToken: string;
  startedAt: number;
}

export interface AccessChat {
  endpoint: string;
  access_token: string;
  room_id: string;
  replayEndpoint?: string;
  replayAccessToken?: string;
}

export interface ChatmanCaption {
  id: string;
  text: string;
  username?: string;
  displayName?: string;
  timestamp: number;
  offsetMs: number;
}

export interface ChatHistoryPage {
  messages: unknown[];
  cursor: string;
  done: boolean;
}

export interface ChatAuthPageMessage extends SpaceChatAuth {
  source: typeof CHAT_AUTH_MESSAGE_SOURCE;
  type: typeof CHAT_AUTH_MESSAGE_TYPE;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function walkStrings(
  value: unknown,
  visit: (key: string, text: string, node: Record<string, unknown>) => void,
  depth = 0
): void {
  const record = asRecord(value);
  if (!record || depth > 8) return;
  for (const [key, nested] of Object.entries(record)) {
    if (typeof nested === "string") visit(key, nested, record);
    else walkStrings(nested, visit, depth + 1);
  }
}

export function spaceIdFromUrl(url: string): string {
  const match = url.match(/\/i\/(?:spaces|broadcasts)\/([A-Za-z0-9]+)/i);
  return match?.[1] ?? "";
}

export function spaceIdFromDocument(root: ParentNode, pageUrl = ""): string {
  const fromPage = spaceIdFromUrl(pageUrl);
  if (fromPage) return fromPage;
  const links = root.querySelectorAll?.('a[href*="/i/spaces/"], a[href*="/i/broadcasts/"]') ?? [];
  for (const link of links) {
    const href = link.getAttribute("href") || "";
    const id = spaceIdFromUrl(href);
    if (id) return id;
  }
  return "";
}

export function isSpaceMetadataUrl(url: string): boolean {
  return /AudioSpace(?:ById|ByRestId)?|live_video_stream\/status/i.test(url);
}

export function isChatmanSocketUrl(url: string): boolean {
  return /\/chatapi\/v1\/chatnow|chatman|pscp\.tv/i.test(url);
}

export function httpEndpointFromChatnow(wsUrl: string): string {
  return wsUrl
    .replace(/\/chatapi\/v1\/chatnow.*$/i, "")
    .replace(/^ws/i, "http");
}

export function emptySpaceChatAuth(): SpaceChatAuth {
  return {
    spaceId: "",
    mediaKey: "",
    chatToken: "",
    endpoint: "",
    accessToken: "",
    startedAt: 0
  };
}

export function mergeSpaceChatAuth(
  current: SpaceChatAuth,
  incoming: Partial<SpaceChatAuth>
): SpaceChatAuth {
  return {
    spaceId: incoming.spaceId?.trim() || current.spaceId,
    mediaKey: incoming.mediaKey?.trim() || current.mediaKey,
    chatToken: incoming.chatToken?.trim() || current.chatToken,
    endpoint: incoming.endpoint?.trim() || current.endpoint,
    accessToken: incoming.accessToken?.trim() || current.accessToken,
    startedAt: incoming.startedAt && incoming.startedAt > 0 ? incoming.startedAt : current.startedAt
  };
}

export function hasChatAuthProgress(auth: Partial<SpaceChatAuth>): boolean {
  return Boolean(
    auth.spaceId ||
    auth.mediaKey ||
    auth.chatToken ||
    (auth.endpoint && auth.accessToken)
  );
}

export function canConnectChat(auth: Partial<SpaceChatAuth>): boolean {
  return Boolean(auth.chatToken || (auth.endpoint && auth.accessToken));
}

export function extractSpaceChatAuth(
  payload: unknown,
  requestUrl = "",
  pageUrl = ""
): SpaceChatAuth | null {
  const auth = emptySpaceChatAuth();
  const root = asRecord(payload);
  const data = asRecord(root?.data) ?? root;
  const audioSpace = asRecord(data?.audioSpace) ?? asRecord(data?.audio_space);
  const metadata = asRecord(audioSpace?.metadata) ?? audioSpace;
  auth.spaceId = asString(metadata?.rest_id) || asString(audioSpace?.rest_id);
  auth.mediaKey = asString(metadata?.media_key) || asString(metadata?.mediaKey);
  const started = metadata?.started_at ?? metadata?.start;
  const startedAt = typeof started === "number" ? started : Number(started);
  if (Number.isFinite(startedAt) && startedAt > 0) auth.startedAt = startedAt;

  const mediaFromUrl = requestUrl.match(/live_video_stream\/status\/([^/?#]+)/i);
  if (mediaFromUrl?.[1] && !auth.mediaKey) auth.mediaKey = mediaFromUrl[1];

  walkStrings(payload, (key, text, node) => {
    if (/^(chatToken|chat_token)$/i.test(key) && !auth.chatToken) auth.chatToken = text;
    if (key === "endpoint" && /pscp\.tv|chatman/i.test(text) && !auth.endpoint) {
      auth.endpoint = text;
      const sibling = asString(node.access_token) || asString(node.accessToken);
      if (sibling) auth.accessToken = sibling;
    }
    if (/^(access_token|accessToken)$/i.test(key) && /pscp\.tv|chatman/i.test(
      asString(node.endpoint)
    ) && !auth.accessToken) {
      auth.accessToken = text;
    }
  });

  if (!auth.spaceId) auth.spaceId = spaceIdFromUrl(pageUrl) || spaceIdFromUrl(requestUrl);
  return hasChatAuthProgress(auth) ? auth : null;
}

export function isChatAuthPageMessage(value: unknown): value is ChatAuthPageMessage {
  const record = asRecord(value);
  return Boolean(
    record &&
    record.source === CHAT_AUTH_MESSAGE_SOURCE &&
    record.type === CHAT_AUTH_MESSAGE_TYPE &&
    hasChatAuthProgress(record)
  );
}

export function isCaptionPageMessage(value: unknown): value is ChatmanCaption & {
  source: typeof CHAT_AUTH_MESSAGE_SOURCE;
  type: typeof CHAT_CAPTION_MESSAGE_TYPE;
} {
  const record = asRecord(value);
  return Boolean(
    record &&
    record.source === CHAT_AUTH_MESSAGE_SOURCE &&
    record.type === CHAT_CAPTION_MESSAGE_TYPE &&
    typeof record.text === "string" &&
    record.text.trim()
  );
}

export function isSpaceAuthRequestMessage(value: unknown): value is {
  source: typeof CHAT_AUTH_MESSAGE_SOURCE;
  type: typeof CHAT_AUTH_REQUEST_TYPE;
  spaceId?: string;
} {
  const record = asRecord(value);
  return Boolean(
    record &&
    record.source === CHAT_AUTH_MESSAGE_SOURCE &&
    record.type === CHAT_AUTH_REQUEST_TYPE
  );
}

export function chatnowUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\/+$/, "");
  return `${trimmed.replace(/^http/i, "ws")}/chatapi/v1/chatnow`;
}

export function chatHistoryUrl(endpoint: string): string {
  const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
  return new URL("chatapi/v1/history", base).href;
}

export function authHandshakeMessage(accessToken: string): string {
  return JSON.stringify({
    payload: JSON.stringify({ access_token: accessToken }),
    kind: 3
  });
}

export function joinRoomMessage(room: string): string {
  return JSON.stringify({
    payload: JSON.stringify({
      body: JSON.stringify({ room }),
      kind: 1
    }),
    kind: 2
  });
}

export function formatChatmanSpeaker(caption: ChatmanCaption): string | undefined {
  const handle = caption.username?.replace(/^@/, "").trim();
  const name = caption.displayName?.trim();
  if (name && handle && name !== handle) return `${name} @${handle}`;
  if (handle) return `@${handle}`;
  if (name) return name;
  return undefined;
}

export function parseChatmanCaption(raw: unknown, startedAt = 0): ChatmanCaption | null {
  const outer = asRecord(parseJson(raw));
  if (!outer || outer.kind !== MessageKind.CHAT) return null;
  const chat = asRecord(parseJson(outer.payload));
  if (!chat) return null;
  const data = asRecord(parseJson(chat.body));
  if (!data || !data.final || !asString(data.body)) return null;
  const id = asString(data.uuid) || asString(chat.uuid);
  if (!id) return null;
  const timestamp = Number(data.timestamp) || 0;
  const username = asString(data.username) || asString(asRecord(chat.sender)?.username);
  const displayName = asString(data.displayName) ||
    asString(asRecord(chat.sender)?.display_name) ||
    asString(asRecord(chat.sender)?.displayName);
  return {
    id,
    text: asString(data.body),
    username: username || undefined,
    displayName: displayName || undefined,
    timestamp,
    offsetMs: startedAt > 0 ? Math.max(0, timestamp - startedAt) : 0
  };
}

export function formatCaptionClock(ms: number): string {
  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / 1000 / 60) % 60);
  const hours = Math.floor(ms / 1000 / 3600);
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
}

export function formatSrtTimestamp(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms / 60_000) % 60);
  const seconds = Math.floor((ms / 1000) % 60);
  const millis = Math.floor(ms % 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

export function captionsToSrt(captions: ChatmanCaption[], cueDurationMs = 3000): string {
  const cues = [...captions].sort((left, right) => left.offsetMs - right.offsetMs);
  return cues.map((cue, index) => {
    const start = cue.offsetMs;
    const next = cues[index + 1];
    const end = Math.max(start + 500, next ? next.offsetMs : start + cueDurationMs);
    const speaker = cue.username ? `${cue.username}: ` : "";
    return `${index + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${speaker}${cue.text}`;
  }).join("\n\n");
}

export function dedupeCaptions(captions: ChatmanCaption[]): ChatmanCaption[] {
  const seen = new Set<string>();
  const unique: ChatmanCaption[] = [];
  for (const caption of captions) {
    if (seen.has(caption.id)) continue;
    seen.add(caption.id);
    unique.push(caption);
  }
  return unique;
}

export async function accessChatPublic(
  chatToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<AccessChat> {
  if (!chatToken.trim()) throw new Error("缺少 chat token，无法连接字幕数据流");
  let lastError: Error | null = null;
  for (const url of ACCESS_CHAT_URLS) {
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        body: JSON.stringify({ chat_token: chatToken })
      });
      const payload = await response.json().catch(() => null);
      const record = asRecord(payload);
      const endpoint = asString(record?.endpoint) || asString(record?.replay_endpoint);
      const accessToken = asString(record?.access_token) ||
        asString(record?.accessToken) ||
        asString(record?.replay_access_token);
      if (!response.ok || !endpoint || !accessToken) {
        const detail = asString(asRecord(record?.error)?.message) ||
          `accessChatPublic 失败（HTTP ${response.status}）`;
        throw new Error(detail);
      }
      const replayEndpoint = asString(record?.replay_endpoint);
      const replayAccessToken = asString(record?.replay_access_token);
      return {
        endpoint,
        access_token: accessToken,
        room_id: asString(record?.room_id),
        ...(replayEndpoint ? { replayEndpoint } : {}),
        ...(replayAccessToken ? { replayAccessToken } : {})
      };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError ?? new Error("无法获取字幕聊天通道");
}

export async function getChatHistory(
  endpoint: string,
  roomId: string,
  accessToken: string,
  cursor = "",
  fetchImpl: typeof fetch = fetch
): Promise<ChatHistoryPage> {
  const response = await fetchImpl(chatHistoryUrl(endpoint), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    body: JSON.stringify({
      room: roomId,
      access_token: accessToken,
      cursor
    })
  });
  if (response.status === 503) return { messages: [], cursor: "", done: true };
  const payload = await response.json().catch(() => null);
  const record = asRecord(payload);
  if (!response.ok) {
    const error = new Error(`chat history 失败（HTTP ${response.status}）`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return {
    messages: Array.isArray(record?.messages) ? record.messages : [],
    cursor: asString(record?.cursor),
    done: false
  };
}
