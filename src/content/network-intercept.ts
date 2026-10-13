import {
  CHAT_AUTH_MESSAGE_SOURCE,
  CHAT_AUTH_MESSAGE_TYPE,
  CHAT_AUTH_REQUEST_TYPE,
  CHAT_CAPTION_MESSAGE_TYPE,
  accessChatPublic,
  emptySpaceChatAuth,
  extractSpaceChatAuth,
  hasChatAuthProgress,
  httpEndpointFromChatnow,
  isChatmanSocketUrl,
  isSpaceAuthRequestMessage,
  isSpaceMetadataUrl,
  mergeSpaceChatAuth,
  parseChatmanCaption,
  spaceIdFromUrl,
  type SpaceChatAuth
} from "../shared/chatman";

const INSTALLED = "__xspacesTranslatorIntercept";
const TWITTER_BEARER =
  "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

type InterceptTarget = {
  fetch: typeof fetch;
  XMLHttpRequest: typeof XMLHttpRequest;
  WebSocket?: typeof WebSocket;
  location: { href: string };
  cookie?: string;
  postMessage: (message: unknown, targetOrigin: string) => void;
  addEventListener?: (type: string, listener: (event: MessageEvent) => void) => void;
  removeEventListener?: (type: string, listener: (event: MessageEvent) => void) => void;
  performance?: { getEntriesByType: (type: string) => Array<{ name: string }> };
};

type FlaggedTarget = InterceptTarget & { __xspacesTranslatorIntercept?: boolean };

type CapturedHeaders = {
  authorization: string;
  csrf: string;
};

export function csrfFromCookie(cookie: string): string {
  const match = cookie.match(/(?:^|; )ct0=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

export function spaceMetadataResourceUrls(entries: Array<{ name: string }>): string[] {
  return [...new Set(entries.map((entry) => entry.name).filter(isSpaceMetadataUrl))];
}

function publishAuth(target: InterceptTarget, auth: SpaceChatAuth): void {
  target.postMessage({
    source: CHAT_AUTH_MESSAGE_SOURCE,
    type: CHAT_AUTH_MESSAGE_TYPE,
    ...auth
  }, "*");
}

function publishCaption(target: InterceptTarget, caption: ReturnType<typeof parseChatmanCaption>): void {
  if (!caption) return;
  target.postMessage({
    source: CHAT_AUTH_MESSAGE_SOURCE,
    type: CHAT_CAPTION_MESSAGE_TYPE,
    ...caption
  }, "*");
}

function requestUrlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof Request) return input.url;
  return String(input);
}

function requestMightBeSpace(url: string, init?: RequestInit, input?: RequestInfo | URL): boolean {
  if (isSpaceMetadataUrl(url)) return true;
  const body = typeof init?.body === "string" ? init.body : "";
  if (/AudioSpace|chatToken|chat_token/i.test(body)) return true;
  if (input instanceof Request) {
    const headerUrl = `${url} ${input.headers.get("x-twitter-client-event-source") ?? ""}`;
    return /AudioSpace|live_video_stream/i.test(headerUrl);
  }
  return false;
}

function replayHeaders(target: InterceptTarget, captured: CapturedHeaders): HeadersInit {
  const csrf = captured.csrf || csrfFromCookie(target.cookie ?? "");
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization: captured.authorization || TWITTER_BEARER
  };
  if (csrf) {
    headers["x-csrf-token"] = csrf;
    headers["x-twitter-auth-type"] = "OAuth2Session";
    headers["x-twitter-active-user"] = "yes";
  }
  return headers;
}

function captureRequestHeaders(
  captured: CapturedHeaders,
  input: RequestInfo | URL,
  init?: RequestInit
): void {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  const authorization = headers.get("authorization");
  const csrf = headers.get("x-csrf-token");
  if (authorization) captured.authorization = authorization;
  if (csrf) captured.csrf = csrf;
}

function inspectPayload(
  target: InterceptTarget,
  url: string,
  payload: unknown,
  last: { auth: SpaceChatAuth | null }
): void {
  const extracted = extractSpaceChatAuth(payload, url, target.location.href);
  if (!extracted || !hasChatAuthProgress(extracted)) return;
  last.auth = last.auth ? mergeSpaceChatAuth(last.auth, extracted) : extracted;
  publishAuth(target, last.auth);
}

async function exchangeChatToken(
  target: InterceptTarget,
  originalFetch: typeof fetch,
  last: { auth: SpaceChatAuth | null },
  exchanging: { current: Promise<void> | null }
): Promise<void> {
  const auth = last.auth;
  if (!auth?.chatToken || auth.accessToken || exchanging.current) return;
  exchanging.current = accessChatPublic(auth.chatToken, originalFetch)
    .then((access) => {
      last.auth = mergeSpaceChatAuth(auth, {
        endpoint: access.endpoint,
        accessToken: access.access_token,
        spaceId: access.room_id
      });
      if (last.auth) publishAuth(target, last.auth);
    })
    .catch(() => undefined)
    .finally(() => {
      exchanging.current = null;
    });
  await exchanging.current;
}

function instrumentSocket(
  target: InterceptTarget,
  socket: WebSocket,
  url: string,
  last: { auth: SpaceChatAuth | null }
): void {
  if (!isChatmanSocketUrl(url)) return;
  const originalSend = socket.send.bind(socket);
  socket.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
    try {
      const extracted = extractSpaceChatAuth(
        JSON.parse(String(data)) as unknown,
        url,
        target.location.href
      );
      const endpoint = httpEndpointFromChatnow(url);
      const merged = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
        ...(extracted ?? {}),
        endpoint: extracted?.endpoint || endpoint
      });
      if (hasChatAuthProgress(merged)) {
        last.auth = merged;
        publishAuth(target, merged);
      }
      const record = JSON.parse(String(data)) as { kind?: number; payload?: string };
      const payload = JSON.parse(String(record.payload ?? "{}")) as {
        access_token?: string;
        body?: string;
      };
      if (record.kind === 3 && payload.access_token) {
        last.auth = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
          endpoint,
          accessToken: payload.access_token
        });
        publishAuth(target, last.auth);
      }
      if (record.kind === 2 && payload.body) {
        const body = JSON.parse(payload.body) as { room?: string };
        if (body.room) {
          last.auth = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
            spaceId: body.room,
            endpoint
          });
          publishAuth(target, last.auth);
        }
      }
    } catch {
      // Handshake frames that are not JSON can be ignored.
    }
    return originalSend(data);
  };
  socket.addEventListener("message", (event) => {
    publishCaption(target, parseChatmanCaption(event.data));
  });
}

function wrapWebSocket(
  Native: typeof WebSocket,
  target: InterceptTarget,
  last: { auth: SpaceChatAuth | null }
): typeof WebSocket {
  const Wrapped = function (
    this: WebSocket,
    url: string | URL,
    protocols?: string | string[]
  ) {
    const socket = protocols === undefined ? new Native(url) : new Native(url, protocols);
    instrumentSocket(target, socket, String(url), last);
    return socket;
  } as unknown as typeof WebSocket;
  Wrapped.prototype = Native.prototype;
  Object.assign(Wrapped, Native);
  return Wrapped;
}

function originOf(target: InterceptTarget): string {
  try {
    return new URL(target.location.href).origin;
  } catch {
    return "https://x.com";
  }
}

function audioSpaceQueryId(entries: Array<{ name: string }>): string {
  for (const entry of entries) {
    const match = entry.name.match(/graphql\/([^/?#]+)\/AudioSpaceById/i);
    if (match?.[1]) return match[1];
  }
  return "";
}

async function fetchJson(
  originalFetch: typeof fetch,
  url: string,
  headers: HeadersInit
): Promise<unknown> {
  const response = await originalFetch(url, { credentials: "include", headers });
  return response.clone().json();
}

async function replaySpaceMetadata(
  target: InterceptTarget,
  originalFetch: typeof fetch,
  last: { auth: SpaceChatAuth | null },
  captured: CapturedHeaders,
  spaceId = ""
): Promise<void> {
  const headers = replayHeaders(target, captured);
  const entries = target.performance?.getEntriesByType("resource") ?? [];
  const urls = spaceMetadataResourceUrls(entries);
  for (const url of urls) {
    try {
      inspectPayload(target, url, await fetchJson(originalFetch, url, headers), last);
    } catch {
      // Replay is best-effort; the live intercept remains the primary path.
    }
  }
  const id = spaceId || last.auth?.spaceId || "";
  const queryId = audioSpaceQueryId(entries);
  if (id && queryId && !last.auth?.mediaKey) {
    const variables = encodeURIComponent(JSON.stringify({
      id,
      isMetatagsQuery: true,
      withReplays: true,
      withListeners: true
    }));
    const url = `${originOf(target)}/i/api/graphql/${queryId}/AudioSpaceById?variables=${variables}`;
    try {
      inspectPayload(target, url, await fetchJson(originalFetch, url, headers), last);
    } catch {
      // Query IDs rotate; intercepted live_video_stream remains the fallback.
    }
  }
  const mediaKey = last.auth?.mediaKey ?? "";
  if (mediaKey && !last.auth?.chatToken) {
    const url = `${originOf(target)}/i/api/1.1/live_video_stream/status/${mediaKey}?client=web`;
    try {
      inspectPayload(target, url, await fetchJson(originalFetch, url, headers), last);
    } catch {
      // Chat token fetch can fail without X's client transaction headers.
    }
  }
  if (last.auth) publishAuth(target, last.auth);
}

async function replayAndExchange(
  target: InterceptTarget,
  originalFetch: typeof fetch,
  last: { auth: SpaceChatAuth | null },
  captured: CapturedHeaders,
  exchanging: { current: Promise<void> | null },
  spaceId = ""
): Promise<void> {
  await replaySpaceMetadata(target, originalFetch, last, captured, spaceId);
  await exchangeChatToken(target, originalFetch, last, exchanging);
}

export function installNetworkIntercept(target: InterceptTarget): () => void {
  const flagged = target as FlaggedTarget;
  if (flagged[INSTALLED]) return () => undefined;
  flagged[INSTALLED] = true;
  const last = { auth: null as SpaceChatAuth | null };
  const captured: CapturedHeaders = { authorization: "", csrf: "" };
  const exchanging = { current: null as Promise<void> | null };

  const originalFetch = target.fetch.bind(target);
  target.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captureRequestHeaders(captured, input, init);
    const response = await originalFetch(input, init);
    try {
      const url = requestUrlOf(input);
      if (requestMightBeSpace(url, init, input)) {
        void response.clone().json()
          .then((payload) => {
            inspectPayload(target, url, payload, last);
            return exchangeChatToken(target, originalFetch, last, exchanging);
          })
          .catch(() => undefined);
      }
    } catch {
      // Keep the original Space request intact even if inspection fails.
    }
    return response;
  }) as typeof fetch;

  const xhr = target.XMLHttpRequest.prototype as XMLHttpRequestPrototype;
  const originalOpen = xhr.open;
  const originalSend = xhr.send;
  xhr.open = function open(
    this: XMLHttpRequest & { __xspacesUrl?: string },
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ) {
    this.__xspacesUrl = String(url);
    return originalOpen.call(this, method, url, async ?? true, username, password);
  } as typeof XMLHttpRequest.prototype.open;
  xhr.send = function send(
    this: XMLHttpRequest & { __xspacesUrl?: string },
    body?: Document | XMLHttpRequestBodyInit | null
  ) {
    this.addEventListener("load", () => {
      const url = this.__xspacesUrl ?? "";
      if (!isSpaceMetadataUrl(url)) return;
      try {
        inspectPayload(target, url, JSON.parse(this.responseText) as unknown, last);
        void exchangeChatToken(target, originalFetch, last, exchanging);
      } catch {
        // Ignore non-JSON Space responses.
      }
    });
    return originalSend.call(this, body);
  };

  const NativeWebSocket = target.WebSocket;
  if (NativeWebSocket) {
    target.WebSocket = wrapWebSocket(NativeWebSocket, target, last);
  }

  const onMessage = (event: MessageEvent) => {
    if (!isSpaceAuthRequestMessage(event.data)) return;
    void replayAndExchange(
      target,
      originalFetch,
      last,
      captured,
      exchanging,
      typeof event.data.spaceId === "string" ? event.data.spaceId : ""
    );
  };
  target.addEventListener?.("message", onMessage);

  const replay = () => {
    void replayAndExchange(
      target,
      originalFetch,
      last,
      captured,
      exchanging,
      spaceIdFromUrl(target.location.href)
    );
  };
  const replayTimer = setTimeout(replay, 0);
  const delayedReplay = setTimeout(replay, 1500);

  return () => {
    clearTimeout(replayTimer);
    clearTimeout(delayedReplay);
    target.removeEventListener?.("message", onMessage);
    target.fetch = originalFetch;
    xhr.open = originalOpen;
    xhr.send = originalSend;
    if (NativeWebSocket) target.WebSocket = NativeWebSocket;
    delete flagged[INSTALLED];
  };
}

type XMLHttpRequestPrototype = {
  open: typeof XMLHttpRequest.prototype.open;
  send: typeof XMLHttpRequest.prototype.send;
};
