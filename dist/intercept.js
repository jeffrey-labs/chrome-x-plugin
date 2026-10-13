(function() {
  "use strict";
  const CHAT_AUTH_MESSAGE_SOURCE = "x-spaces-translator";
  const CHAT_AUTH_MESSAGE_TYPE = "SPACE_CHAT_AUTH";
  const CHAT_AUTH_REQUEST_TYPE = "REQUEST_SPACE_AUTH";
  const CHAT_CAPTION_MESSAGE_TYPE = "SPACE_CAPTION";
  const ACCESS_CHAT_URLS = [
    "https://proxsee.pscp.tv/api/v2/accessChatPublic",
    "https://proxsee-cf.pscp.tv/api/v2/accessChatPublic"
  ];
  const MessageKind = {
    CHAT: 1
  };
  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }
  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }
  function parseJson(value) {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (!trimmed || trimmed[0] !== "{" && trimmed[0] !== "[") return value;
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  function walkStrings(value, visit, depth = 0) {
    const record = asRecord(value);
    if (!record || depth > 8) return;
    for (const [key, nested] of Object.entries(record)) {
      if (typeof nested === "string") visit(key, nested, record);
      else walkStrings(nested, visit, depth + 1);
    }
  }
  function spaceIdFromUrl(url) {
    const match = url.match(/\/i\/(?:spaces|broadcasts)\/([A-Za-z0-9]+)/i);
    return match?.[1] ?? "";
  }
  function isSpaceMetadataUrl(url) {
    return /AudioSpace(?:ById|ByRestId)?|live_video_stream\/status/i.test(url);
  }
  function isChatmanSocketUrl(url) {
    return /\/chatapi\/v1\/chatnow|chatman|pscp\.tv/i.test(url);
  }
  function httpEndpointFromChatnow(wsUrl) {
    return wsUrl.replace(/\/chatapi\/v1\/chatnow.*$/i, "").replace(/^ws/i, "http");
  }
  function emptySpaceChatAuth() {
    return {
      spaceId: "",
      mediaKey: "",
      chatToken: "",
      endpoint: "",
      accessToken: "",
      startedAt: 0
    };
  }
  function mergeSpaceChatAuth(current, incoming) {
    return {
      spaceId: incoming.spaceId?.trim() || current.spaceId,
      mediaKey: incoming.mediaKey?.trim() || current.mediaKey,
      chatToken: incoming.chatToken?.trim() || current.chatToken,
      endpoint: incoming.endpoint?.trim() || current.endpoint,
      accessToken: incoming.accessToken?.trim() || current.accessToken,
      startedAt: incoming.startedAt && incoming.startedAt > 0 ? incoming.startedAt : current.startedAt
    };
  }
  function hasChatAuthProgress(auth) {
    return Boolean(
      auth.spaceId || auth.mediaKey || auth.chatToken || auth.endpoint && auth.accessToken
    );
  }
  function extractSpaceChatAuth(payload, requestUrl = "", pageUrl = "") {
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
  function isSpaceAuthRequestMessage(value) {
    const record = asRecord(value);
    return Boolean(
      record && record.source === CHAT_AUTH_MESSAGE_SOURCE && record.type === CHAT_AUTH_REQUEST_TYPE
    );
  }
  function parseChatmanCaption(raw, startedAt = 0) {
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
    const displayName = asString(data.displayName) || asString(asRecord(chat.sender)?.display_name) || asString(asRecord(chat.sender)?.displayName);
    return {
      id,
      text: asString(data.body),
      username: username || void 0,
      displayName: displayName || void 0,
      timestamp,
      offsetMs: startedAt > 0 ? Math.max(0, timestamp - startedAt) : 0
    };
  }
  async function accessChatPublic(chatToken, fetchImpl = fetch) {
    if (!chatToken.trim()) throw new Error("缺少 chat token，无法连接字幕数据流");
    let lastError = null;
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
        const accessToken = asString(record?.access_token) || asString(record?.accessToken) || asString(record?.replay_access_token);
        if (!response.ok || !endpoint || !accessToken) {
          const detail = asString(asRecord(record?.error)?.message) || `accessChatPublic 失败（HTTP ${response.status}）`;
          throw new Error(detail);
        }
        const replayEndpoint = asString(record?.replay_endpoint);
        const replayAccessToken = asString(record?.replay_access_token);
        return {
          endpoint,
          access_token: accessToken,
          room_id: asString(record?.room_id),
          ...replayEndpoint ? { replayEndpoint } : {},
          ...replayAccessToken ? { replayAccessToken } : {}
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError ?? new Error("无法获取字幕聊天通道");
  }
  const INSTALLED = "__xspacesTranslatorIntercept";
  const TWITTER_BEARER = "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
  function csrfFromCookie(cookie) {
    const match = cookie.match(/(?:^|; )ct0=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }
  function spaceMetadataResourceUrls(entries) {
    return [...new Set(entries.map((entry) => entry.name).filter(isSpaceMetadataUrl))];
  }
  function publishAuth(target, auth) {
    target.postMessage({
      source: CHAT_AUTH_MESSAGE_SOURCE,
      type: CHAT_AUTH_MESSAGE_TYPE,
      ...auth
    }, "*");
  }
  function publishCaption(target, caption) {
    if (!caption) return;
    target.postMessage({
      source: CHAT_AUTH_MESSAGE_SOURCE,
      type: CHAT_CAPTION_MESSAGE_TYPE,
      ...caption
    }, "*");
  }
  function requestUrlOf(input) {
    if (typeof input === "string") return input;
    if (input instanceof Request) return input.url;
    return String(input);
  }
  function requestMightBeSpace(url, init, input) {
    if (isSpaceMetadataUrl(url)) return true;
    const body = typeof init?.body === "string" ? init.body : "";
    if (/AudioSpace|chatToken|chat_token/i.test(body)) return true;
    if (input instanceof Request) {
      const headerUrl = `${url} ${input.headers.get("x-twitter-client-event-source") ?? ""}`;
      return /AudioSpace|live_video_stream/i.test(headerUrl);
    }
    return false;
  }
  function replayHeaders(target, captured) {
    const csrf = captured.csrf || csrfFromCookie(target.cookie ?? "");
    const headers = {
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
  function captureRequestHeaders(captured, input, init) {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : void 0)
    );
    const authorization = headers.get("authorization");
    const csrf = headers.get("x-csrf-token");
    if (authorization) captured.authorization = authorization;
    if (csrf) captured.csrf = csrf;
  }
  function inspectPayload(target, url, payload, last) {
    const extracted = extractSpaceChatAuth(payload, url, target.location.href);
    if (!extracted || !hasChatAuthProgress(extracted)) return;
    last.auth = last.auth ? mergeSpaceChatAuth(last.auth, extracted) : extracted;
    publishAuth(target, last.auth);
  }
  async function exchangeChatToken(target, originalFetch, last, exchanging) {
    const auth = last.auth;
    if (!auth?.chatToken || auth.accessToken || exchanging.current) return;
    exchanging.current = accessChatPublic(auth.chatToken, originalFetch).then((access) => {
      last.auth = mergeSpaceChatAuth(auth, {
        endpoint: access.endpoint,
        accessToken: access.access_token,
        spaceId: access.room_id
      });
      if (last.auth) publishAuth(target, last.auth);
    }).catch(() => void 0).finally(() => {
      exchanging.current = null;
    });
    await exchanging.current;
  }
  function instrumentSocket(target, socket, url, last) {
    if (!isChatmanSocketUrl(url)) return;
    const originalSend = socket.send.bind(socket);
    socket.send = (data) => {
      try {
        const extracted = extractSpaceChatAuth(
          JSON.parse(String(data)),
          url,
          target.location.href
        );
        const endpoint = httpEndpointFromChatnow(url);
        const merged = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
          ...extracted ?? {},
          endpoint: extracted?.endpoint || endpoint
        });
        if (hasChatAuthProgress(merged)) {
          last.auth = merged;
          publishAuth(target, merged);
        }
        const record = JSON.parse(String(data));
        const payload = JSON.parse(String(record.payload ?? "{}"));
        if (record.kind === 3 && payload.access_token) {
          last.auth = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
            endpoint,
            accessToken: payload.access_token
          });
          publishAuth(target, last.auth);
        }
        if (record.kind === 2 && payload.body) {
          const body = JSON.parse(payload.body);
          if (body.room) {
            last.auth = mergeSpaceChatAuth(last.auth ?? emptySpaceChatAuth(), {
              spaceId: body.room,
              endpoint
            });
            publishAuth(target, last.auth);
          }
        }
      } catch {
      }
      return originalSend(data);
    };
    socket.addEventListener("message", (event) => {
      publishCaption(target, parseChatmanCaption(event.data));
    });
  }
  function wrapWebSocket(Native, target, last) {
    const Wrapped = function(url, protocols) {
      const socket = protocols === void 0 ? new Native(url) : new Native(url, protocols);
      instrumentSocket(target, socket, String(url), last);
      return socket;
    };
    Wrapped.prototype = Native.prototype;
    Object.assign(Wrapped, Native);
    return Wrapped;
  }
  function originOf(target) {
    try {
      return new URL(target.location.href).origin;
    } catch {
      return "https://x.com";
    }
  }
  function audioSpaceQueryId(entries) {
    for (const entry of entries) {
      const match = entry.name.match(/graphql\/([^/?#]+)\/AudioSpaceById/i);
      if (match?.[1]) return match[1];
    }
    return "";
  }
  async function fetchJson(originalFetch, url, headers) {
    const response = await originalFetch(url, { credentials: "include", headers });
    return response.clone().json();
  }
  async function replaySpaceMetadata(target, originalFetch, last, captured, spaceId = "") {
    const headers = replayHeaders(target, captured);
    const entries = target.performance?.getEntriesByType("resource") ?? [];
    const urls = spaceMetadataResourceUrls(entries);
    for (const url of urls) {
      try {
        inspectPayload(target, url, await fetchJson(originalFetch, url, headers), last);
      } catch {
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
      }
    }
    const mediaKey = last.auth?.mediaKey ?? "";
    if (mediaKey && !last.auth?.chatToken) {
      const url = `${originOf(target)}/i/api/1.1/live_video_stream/status/${mediaKey}?client=web`;
      try {
        inspectPayload(target, url, await fetchJson(originalFetch, url, headers), last);
      } catch {
      }
    }
    if (last.auth) publishAuth(target, last.auth);
  }
  async function replayAndExchange(target, originalFetch, last, captured, exchanging, spaceId = "") {
    await replaySpaceMetadata(target, originalFetch, last, captured, spaceId);
    await exchangeChatToken(target, originalFetch, last, exchanging);
  }
  function installNetworkIntercept(target) {
    const flagged = target;
    if (flagged[INSTALLED]) return () => void 0;
    flagged[INSTALLED] = true;
    const last = { auth: null };
    const captured = { authorization: "", csrf: "" };
    const exchanging = { current: null };
    const originalFetch = target.fetch.bind(target);
    target.fetch = (async (input, init) => {
      captureRequestHeaders(captured, input, init);
      const response = await originalFetch(input, init);
      try {
        const url = requestUrlOf(input);
        if (requestMightBeSpace(url, init, input)) {
          void response.clone().json().then((payload) => {
            inspectPayload(target, url, payload, last);
            return exchangeChatToken(target, originalFetch, last, exchanging);
          }).catch(() => void 0);
        }
      } catch {
      }
      return response;
    });
    const xhr = target.XMLHttpRequest.prototype;
    const originalOpen = xhr.open;
    const originalSend = xhr.send;
    xhr.open = function open(method, url, async, username, password) {
      this.__xspacesUrl = String(url);
      return originalOpen.call(this, method, url, async ?? true, username, password);
    };
    xhr.send = function send(body) {
      this.addEventListener("load", () => {
        const url = this.__xspacesUrl ?? "";
        if (!isSpaceMetadataUrl(url)) return;
        try {
          inspectPayload(target, url, JSON.parse(this.responseText), last);
          void exchangeChatToken(target, originalFetch, last, exchanging);
        } catch {
        }
      });
      return originalSend.call(this, body);
    };
    const NativeWebSocket = target.WebSocket;
    if (NativeWebSocket) {
      target.WebSocket = wrapWebSocket(NativeWebSocket, target, last);
    }
    const onMessage = (event) => {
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
  installNetworkIntercept(window);
})();
