(function() {
  "use strict";
  class SerialTaskQueue {
    tail = Promise.resolve();
    enqueue(task) {
      const result = this.tail.then(task, task);
      this.tail = result.then(() => void 0, () => void 0);
      return result;
    }
  }
  function isMissingReceiverError(error) {
    const text = error instanceof Error ? error.message : String(error);
    return /Could not establish connection|Receiving end does not exist/i.test(text);
  }
  async function sendUntilConnected(send, attempts = 20, delayMs = 50) {
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await send();
      } catch (error) {
        lastError = error;
        if (!isMissingReceiverError(error) || attempt === attempts - 1) throw error;
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not establish connection. Receiving end does not exist.");
  }
  function isRuntimeRequest(value) {
    if (!value || typeof value !== "object" || !("type" in value)) return false;
    const request = value;
    if (request.type === "TEST_CONNECTION") return true;
    if (request.type === "STOP_AUDIO_CAPTURE") return true;
    if (request.type === "PAUSE_AUDIO_CAPTURE") return true;
    if (request.type === "RESUME_AUDIO_CAPTURE") return true;
    if (request.type === "START_CAPTION_STREAM") return true;
    if (request.type === "STOP_CAPTION_STREAM") return true;
    if (request.type === "SPACE_CHAT_AUTH") {
      return typeof request.spaceId === "string" && typeof request.mediaKey === "string" && typeof request.chatToken === "string" && typeof request.endpoint === "string" && typeof request.accessToken === "string";
    }
    if (request.type === "SPACE_CAPTION") {
      return typeof request.id === "string" && typeof request.text === "string" && typeof request.username === "string" && typeof request.displayName === "string";
    }
    if (request.type === "OFFSCREEN_STATUS") {
      return typeof request.active === "boolean" && typeof request.paused === "boolean" && (typeof request.tabId === "number" || request.tabId === null) && typeof request.error === "string";
    }
    if (request.type === "START_AUDIO_CAPTURE") {
      return typeof request.tabId === "number";
    }
    if (request.type === "STT_TRANSCRIPT") {
      return typeof request.text === "string" && typeof request.tabId === "number";
    }
    if (request.type === "STT_ERROR") {
      return typeof request.error === "string" && typeof request.tabId === "number";
    }
    if (request.type !== "TRANSLATE" || !request.segment || typeof request.segment !== "object") {
      return false;
    }
    const segment = request.segment;
    return typeof segment.id === "string" && typeof segment.text === "string";
  }
  const GOOGLE_TRANSLATE_ENDPOINT = "https://translate.googleapis.com/translate_a/single";
  function googleTranslateUrl(text, targetLanguage = "zh-CN") {
    const url = new URL(GOOGLE_TRANSLATE_ENDPOINT);
    url.search = new URLSearchParams({
      client: "gtx",
      sl: "auto",
      tl: targetLanguage,
      dt: "t",
      q: text
    }).toString();
    return url.toString();
  }
  function parseGoogleTranslation(value) {
    if (!Array.isArray(value) || !Array.isArray(value[0])) {
      throw new Error("谷歌翻译返回了无法识别的内容");
    }
    const translation = value[0].map(
      (segment) => Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""
    ).join("").trim();
    if (!translation) throw new Error("谷歌翻译未返回译文");
    return translation;
  }
  function parseTranslationResponse(value) {
    const content = value?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("翻译接口返回了无法识别的内容");
    }
    return content.trim();
  }
  const DEFAULT_SETTINGS = {
    inputMode: "captions",
    provider: "google",
    apiBaseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini",
    targetLanguage: "zh-CN",
    sttApiKey: "",
    sttModel: "whisper-large-v3-turbo",
    audioChunkSeconds: 5
  };
  function normalizeBaseUrl(value) {
    const url = new URL(value.trim());
    if (!["https:", "http:"].includes(url.protocol)) {
      throw new Error("API 地址必须使用 HTTP 或 HTTPS");
    }
    if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("非本机 API 必须使用 HTTPS");
    }
    return url.toString().replace(/\/+$/, "");
  }
  function chatCompletionsUrl(baseUrl) {
    const normalized = normalizeBaseUrl(baseUrl);
    return normalized.endsWith("/chat/completions") ? normalized : `${normalized}/chat/completions`;
  }
  function originPattern(baseUrl) {
    const url = new URL(normalizeBaseUrl(baseUrl));
    return `${url.protocol}//${url.host}/*`;
  }
  async function loadSettings() {
    const local = globalThis.chrome?.storage?.local;
    if (!local?.get) return { ...DEFAULT_SETTINGS };
    const stored = await local.get({ ...DEFAULT_SETTINGS });
    return { ...DEFAULT_SETTINGS, ...stored };
  }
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
  function canConnectChat(auth) {
    return Boolean(auth.chatToken || auth.endpoint && auth.accessToken);
  }
  function chatnowUrl(endpoint) {
    const trimmed = endpoint.replace(/\/+$/, "");
    return `${trimmed.replace(/^http/i, "ws")}/chatapi/v1/chatnow`;
  }
  function chatHistoryUrl(endpoint) {
    const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
    return new URL("chatapi/v1/history", base).href;
  }
  function authHandshakeMessage(accessToken) {
    return JSON.stringify({
      payload: JSON.stringify({ access_token: accessToken }),
      kind: 3
    });
  }
  function joinRoomMessage(room) {
    return JSON.stringify({
      payload: JSON.stringify({
        body: JSON.stringify({ room }),
        kind: 1
      }),
      kind: 2
    });
  }
  function formatChatmanSpeaker(caption) {
    const handle = caption.username?.replace(/^@/, "").trim();
    const name = caption.displayName?.trim();
    if (name && handle && name !== handle) return `${name} @${handle}`;
    if (handle) return `@${handle}`;
    if (name) return name;
    return void 0;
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
  function formatCaptionClock(ms) {
    const seconds = Math.floor(ms / 1e3 % 60);
    const minutes = Math.floor(ms / 1e3 / 60 % 60);
    const hours = Math.floor(ms / 1e3 / 3600);
    return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
  }
  function dedupeCaptions(captions) {
    const seen = /* @__PURE__ */ new Set();
    const unique = [];
    for (const caption of captions) {
      if (seen.has(caption.id)) continue;
      seen.add(caption.id);
      unique.push(caption);
    }
    return unique;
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
  async function getChatHistory(endpoint, roomId, accessToken, cursor = "", fetchImpl = fetch) {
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
      const error = new Error(`chat history 失败（HTTP ${response.status}）`);
      error.status = response.status;
      throw error;
    }
    return {
      messages: Array.isArray(record?.messages) ? record.messages : [],
      cursor: asString(record?.cursor),
      done: false
    };
  }
  const RETRYABLE = /socket hang up|ETIMEDOUT|Failed to fetch|network|HTTP 403/i;
  class CaptionStreamClient {
    constructor(deps) {
      this.deps = deps;
    }
    deps;
    ws = null;
    timer = null;
    closed = true;
    catchingUp = true;
    cursor = "";
    endpoint = "";
    accessToken = "";
    historyEndpoint = "";
    historyToken = "";
    roomId = "";
    startedAt = 0;
    seen = /* @__PURE__ */ new Set();
    isActive() {
      return !this.closed && Boolean(this.accessToken);
    }
    isOpen() {
      const open = this.deps.WebSocket?.OPEN ?? 1;
      return this.ws?.readyState === open;
    }
    hasSocket() {
      const closed = this.deps.WebSocket?.CLOSED ?? 3;
      return Boolean(this.ws) && this.ws.readyState !== closed;
    }
    stop() {
      const wasActive = this.isActive();
      this.closed = true;
      this.accessToken = "";
      this.cursor = "";
      this.catchingUp = true;
      this.ws?.close();
      this.ws = null;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (wasActive) this.deps.onState({ active: false });
    }
    async connect(auth) {
      if (!canConnectChat(auth)) {
        this.deps.onState({ active: false, waiting: true });
        return;
      }
      const access = auth.endpoint && auth.accessToken ? {
        endpoint: auth.endpoint,
        access_token: auth.accessToken,
        room_id: auth.spaceId
      } : await accessChatPublic(auth.chatToken, this.deps.fetch);
      if (this.closed === false && this.accessToken === access.access_token && this.roomId === (access.room_id || auth.spaceId) && (this.isOpen() || this.timer)) {
        return;
      }
      this.stop();
      this.closed = false;
      this.catchingUp = true;
      this.cursor = "";
      this.seen.clear();
      this.applyAccess(access, auth);
      this.deps.onState({ active: true });
      this.openSocket();
      await this.poll();
    }
    applyAccess(access, auth) {
      this.endpoint = access.endpoint;
      this.accessToken = access.access_token;
      this.roomId = access.room_id || auth.spaceId;
      this.startedAt = auth.startedAt || 0;
      this.historyEndpoint = access.replayEndpoint || access.endpoint;
      this.historyToken = access.replayAccessToken || access.access_token;
    }
    openSocket() {
      const Socket = this.deps.WebSocket;
      if (!Socket || !this.endpoint || !this.accessToken || !this.roomId) return;
      this.ws?.close();
      const socket = new Socket(chatnowUrl(this.endpoint));
      this.ws = socket;
      socket.addEventListener("open", () => {
        if (this.closed || this.ws !== socket) return;
        socket.send(authHandshakeMessage(this.accessToken));
        socket.send(joinRoomMessage(this.roomId));
        this.deps.onState({ active: true });
      });
      socket.addEventListener("message", (event) => {
        if (this.closed || this.ws !== socket) return;
        this.emitCaption(parseChatmanCaption(event.data, this.startedAt));
      });
      socket.addEventListener("close", () => {
        if (this.closed || this.ws !== socket) return;
        this.ws = null;
        this.schedule(1e3);
      });
      socket.addEventListener("error", () => {
        if (this.closed || this.ws !== socket) return;
        this.ws = null;
        this.schedule(1e3);
      });
    }
    emitCaption(caption) {
      if (!caption || this.seen.has(caption.id)) return;
      this.seen.add(caption.id);
      this.deps.onCaption(caption);
    }
    schedule(delayMs) {
      if (this.closed) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        void this.poll();
      }, delayMs);
    }
    async poll() {
      if (this.closed) return;
      if (!this.hasSocket()) this.openSocket();
      try {
        const backlog = [];
        while (!this.closed) {
          const page = await getChatHistory(
            this.historyEndpoint,
            this.roomId,
            this.historyToken,
            this.cursor,
            this.deps.fetch
          );
          const captions = dedupeCaptions(
            page.messages.map((message) => parseChatmanCaption(message, this.startedAt)).filter((caption) => Boolean(caption)).filter((caption) => {
              if (this.seen.has(caption.id)) return false;
              this.seen.add(caption.id);
              return true;
            })
          );
          if (this.catchingUp) backlog.push(...captions);
          else for (const caption of captions) this.deps.onCaption(caption);
          if (this.catchingUp && page.cursor && !page.done) {
            this.cursor = page.cursor;
            continue;
          }
          if (this.catchingUp) {
            for (const caption of backlog.slice(-3)) this.deps.onCaption(caption);
          }
          this.catchingUp = false;
          if (page.cursor) this.cursor = page.cursor;
          this.deps.onState({ active: true });
          this.schedule(page.done ? 2e3 : this.deps.pollDelayMs ?? 1500);
          return;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = error.status;
        if (status === 503) {
          this.catchingUp = false;
          this.deps.onState({ active: true });
          this.schedule(2e3);
          return;
        }
        if (RETRYABLE.test(message) || status === 403 || this.isOpen()) {
          this.schedule(this.isOpen() ? 2e3 : 1e3);
          return;
        }
        this.deps.onState({ active: false, error: message || "字幕数据流轮询失败" });
        this.schedule(3e3);
      }
    }
  }
  const PSCP_ORIGIN_RULE_ID = 9001;
  function pscpOriginRules() {
    return [{
      id: PSCP_ORIGIN_RULE_ID,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "Origin", operation: "set", value: "https://x.com" },
          { header: "Referer", operation: "set", value: "https://x.com/" }
        ]
      },
      condition: {
        urlFilter: "||pscp.tv/",
        resourceTypes: [
          "xmlhttprequest",
          "websocket",
          "other"
        ],
        tabIds: [-1]
      }
    }];
  }
  async function installPscpOriginRules() {
    const api = chrome.declarativeNetRequest;
    if (!api?.updateSessionRules) return;
    await api.updateSessionRules({
      removeRuleIds: [PSCP_ORIGIN_RULE_ID],
      addRules: pscpOriginRules()
    });
  }
  const DEV_RELOAD_URL = "ws://127.0.0.1:17373";
  const RECONNECT_DELAY_MS = 1e3;
  function startDevReloadClient() {
    const manifest = chrome.runtime.getManifest();
    if (!manifest.version_name?.endsWith("-dev")) return;
    let reconnectTimer = null;
    const connect = () => {
      const socket = new WebSocket(DEV_RELOAD_URL);
      socket.addEventListener("message", (event) => {
        if (event.data !== "reload") return;
        void chrome.tabs.query({
          url: ["https://x.com/*", "https://twitter.com/*"]
        }).then(async (tabs) => {
          await Promise.all(tabs.map(
            (tab) => typeof tab.id === "number" ? chrome.tabs.sendMessage(tab.id, {
              type: "DEV_RELOAD_PAGE"
            }).catch(() => void 0) : Promise.resolve()
          ));
          setTimeout(() => chrome.runtime.reload(), 150);
        });
      });
      socket.addEventListener("close", () => {
        reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
      });
      socket.addEventListener("error", () => socket.close());
    };
    connect();
    chrome.runtime.onSuspend.addListener(() => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
    });
  }
  const translationQueue = new SerialTaskQueue();
  const CAPTION_ALARM = "caption-stream-keepalive";
  startDevReloadClient();
  void installPscpOriginRules();
  const captionStream = new CaptionStreamClient({
    fetch: (...args) => fetch(...args),
    WebSocket,
    onCaption: (caption) => {
      void translationQueue.enqueue(() => handleStreamCaption(caption));
    },
    onState: (state) => {
      void notifyCaptionStreamState(state);
    }
  });
  async function requestOpenAI(settings, userContent, testOnly = false) {
    if (!settings.apiKey.trim()) throw new Error("请先在扩展设置中填写 API Key");
    const permitted = await chrome.permissions.contains({
      origins: [originPattern(settings.apiBaseUrl)]
    });
    if (!permitted) throw new Error("尚未授权访问 API 域名，请在扩展设置中重新保存");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2e4);
    try {
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await fetch(chatCompletionsUrl(settings.apiBaseUrl), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${settings.apiKey}`
            },
            body: JSON.stringify({
              model: settings.model,
              temperature: 0.1,
              max_tokens: testOnly ? 8 : 1e3,
              messages: [
                {
                  role: "system",
                  content: testOnly ? "Reply with OK only." : `你是实时字幕翻译器。将用户提供的字幕准确、简洁地翻译为${settings.targetLanguage}。保留人名、链接和语气，只输出译文，不解释。`
                },
                { role: "user", content: userContent }
              ]
            }),
            signal: controller.signal
          });
          const payload = await response.json().catch(() => null);
          if (!response.ok) {
            const detail = payload?.error?.message;
            throw new Error(detail || `API 请求失败（HTTP ${response.status}）`);
          }
          return parseTranslationResponse(payload);
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (controller.signal.aborted || attempt === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      throw lastError ?? new Error("翻译请求失败");
    } finally {
      clearTimeout(timeout);
    }
  }
  async function requestGoogle(settings, text) {
    const targetLanguage = /^[a-z]{2}(?:-[A-Z]{2})?$/.test(settings.targetLanguage) ? settings.targetLanguage : "zh-CN";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2e4);
    try {
      const response = await fetch(googleTranslateUrl(text, targetLanguage), {
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`谷歌翻译请求失败（HTTP ${response.status}）`);
      return parseGoogleTranslation(await response.json());
    } finally {
      clearTimeout(timeout);
    }
  }
  async function translate(settings, text, testOnly = false) {
    return settings.provider === "google" ? requestGoogle(settings, text) : requestOpenAI(settings, text, testOnly);
  }
  function readableError(error) {
    if (error instanceof DOMException && error.name === "AbortError") return "翻译请求超时";
    return error instanceof Error ? error.message : "未知错误";
  }
  async function pingOffscreen() {
    await sendUntilConnected(async () => {
      const response = await chrome.runtime.sendMessage({ type: "OFFSCREEN_PING" });
      if (!response?.ok) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
      return response;
    });
  }
  async function sendToOffscreen(message) {
    await sendUntilConnected(() => chrome.runtime.sendMessage(message));
  }
  async function pingContentScript(tabId) {
    const response = await chrome.tabs.sendMessage(tabId, {
      type: "PING_TRANSLATOR"
    });
    return Boolean(response?.ok);
  }
  async function ensureOffscreenDocument() {
    if (await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.closeDocument();
    }
    await chrome.offscreen.createDocument({
      url: "offscreen/index.html",
      reasons: [chrome.offscreen.Reason.USER_MEDIA],
      justification: "Capture and transcribe audio from the active X Spaces tab"
    });
    await pingOffscreen();
  }
  async function ensureContentScript(tabId) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["intercept.js"],
      world: "MAIN"
    }).catch(() => void 0);
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["intercept-bridge.js"]
    }).catch(() => void 0);
    try {
      if (await pingContentScript(tabId)) return;
    } catch {
    }
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
    await sendUntilConnected(async () => {
      if (!await pingContentScript(tabId)) {
        throw new Error("Could not establish connection. Receiving end does not exist.");
      }
    });
  }
  async function captionSession() {
    const stored = await chrome.storage.session.get({
      captionStreamWanted: false,
      captionStreamTabId: null,
      captionStreamAuth: emptySpaceChatAuth()
    });
    return {
      wanted: Boolean(stored.captionStreamWanted),
      tabId: typeof stored.captionStreamTabId === "number" ? stored.captionStreamTabId : null,
      auth: mergeSpaceChatAuth(emptySpaceChatAuth(), stored.captionStreamAuth)
    };
  }
  async function setCaptionKeepAlive(enabled) {
    if (enabled) await chrome.alarms.create(CAPTION_ALARM, { periodInMinutes: 0.5 });
    else await chrome.alarms.clear(CAPTION_ALARM);
  }
  async function notifyCaptionStreamState(state) {
    const { tabId } = await captionSession();
    if (typeof tabId !== "number") return;
    await sendToTab(tabId, {
      type: "CAPTION_STREAM_STATE",
      active: state.active,
      waiting: state.waiting,
      error: state.error
    }).catch(() => void 0);
  }
  const recentCaptions = /* @__PURE__ */ new Map();
  function shouldSkipCaption(caption) {
    const key = caption.id || `${caption.username ?? ""}:${caption.text}`;
    const now = Date.now();
    const last = recentCaptions.get(key);
    if (last && now - last < 4e3) return true;
    recentCaptions.set(key, now);
    if (recentCaptions.size > 300) {
      for (const [item, at] of recentCaptions) {
        if (now - at > 6e4) recentCaptions.delete(item);
      }
    }
    return false;
  }
  async function handleStreamCaption(caption) {
    const { wanted, tabId } = await captionSession();
    if (!wanted || typeof tabId !== "number" || shouldSkipCaption(caption)) return { ok: true };
    const settings = await loadSettings();
    const speaker = formatChatmanSpeaker(caption);
    const clock = caption.offsetMs ? formatCaptionClock(caption.offsetMs) : void 0;
    try {
      const translation = await translate(settings, caption.text);
      await sendToTab(tabId, {
        type: "CAPTION_TRANSLATION",
        source: caption.text,
        translation,
        speaker,
        clock
      });
      return { ok: true, translation };
    } catch (error) {
      await sendToTab(tabId, {
        type: "CAPTION_TRANSLATION_ERROR",
        source: caption.text,
        error: readableError(error),
        speaker,
        clock
      }).catch(() => void 0);
      return { ok: false, error: readableError(error) };
    }
  }
  async function syncCaptionStream() {
    const { wanted, auth } = await captionSession();
    if (!wanted) {
      captionStream.stop();
      await setCaptionKeepAlive(false);
      return;
    }
    if (captionStream.isActive()) return;
    if (!canConnectChat(auth)) {
      await notifyCaptionStreamState({ active: false, waiting: true });
      return;
    }
    await installPscpOriginRules();
    await setCaptionKeepAlive(true);
    try {
      await captionStream.connect(auth);
    } catch (error) {
      await notifyCaptionStreamState({ active: false, error: readableError(error) });
    }
  }
  async function startCaptionStream(tabId) {
    await chrome.storage.session.set({
      captionStreamWanted: true,
      captionStreamTabId: tabId
    });
    await syncCaptionStream();
  }
  async function stopCaptionStream() {
    await chrome.storage.session.set({ captionStreamWanted: false });
    captionStream.stop();
    await setCaptionKeepAlive(false);
  }
  async function storeChatAuth(auth, tabId) {
    const current = await captionSession();
    const nextAuth = mergeSpaceChatAuth(current.auth, auth);
    await chrome.storage.session.set({
      captionStreamAuth: nextAuth,
      ...typeof tabId === "number" ? { captionStreamTabId: tabId } : {}
    });
    if (current.wanted) await syncCaptionStream();
  }
  async function sendToTab(tabId, message) {
    await sendUntilConnected(() => chrome.tabs.sendMessage(tabId, message));
  }
  async function notifyCaptureState(tabId, active, paused = false) {
    await sendToTab(tabId, {
      type: "AUDIO_CAPTURE_STATE",
      active,
      paused
    }).catch(() => void 0);
  }
  async function setActionRunning() {
    await chrome.action.setBadgeText({ text: "ON" });
    await chrome.action.setBadgeBackgroundColor({ color: "#1d9bf0" });
    await chrome.action.setTitle({ title: "点击停止 X Spaces 音频翻译" });
  }
  async function setActionPaused() {
    await chrome.action.setBadgeText({ text: "||" });
    await chrome.action.setBadgeBackgroundColor({ color: "#ffad1f" });
    await chrome.action.setTitle({ title: "已暂停，点击停止；浮窗可点“开始”继续" });
  }
  async function setActionIdle() {
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "点击开始 X Spaces 音频翻译" });
  }
  async function startAudioCapture(tabId, settings) {
    if (!settings.sttApiKey.trim()) throw new Error("请先在设置页填写 Groq API Key");
    await ensureOffscreenDocument();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await sendToOffscreen({
      type: "OFFSCREEN_START",
      streamId,
      tabId,
      sttApiKey: settings.sttApiKey,
      sttModel: settings.sttModel,
      audioChunkSeconds: settings.audioChunkSeconds
    });
    await ensureContentScript(tabId);
    await notifyCaptureState(tabId, true, false);
    await setActionRunning();
  }
  async function stopAudioCapture() {
    const { audioCaptureTabId } = await chrome.storage.session.get("audioCaptureTabId");
    if (await chrome.offscreen.hasDocument()) {
      await sendToOffscreen({ type: "OFFSCREEN_STOP" }).catch(() => void 0);
    }
    if (typeof audioCaptureTabId === "number") {
      await notifyCaptureState(audioCaptureTabId, false, false);
    }
    await setActionIdle();
  }
  async function pauseAudioCapture() {
    const { audioCaptureActive, audioCaptureTabId } = await chrome.storage.session.get({
      audioCaptureActive: false,
      audioCaptureTabId: null
    });
    if (!audioCaptureActive) throw new Error("音频识别尚未启动");
    if (await chrome.offscreen.hasDocument()) {
      await sendToOffscreen({ type: "OFFSCREEN_PAUSE" });
    }
    if (typeof audioCaptureTabId === "number") {
      await notifyCaptureState(audioCaptureTabId, true, true);
    }
    await setActionPaused();
  }
  async function resumeAudioCapture() {
    const { audioCaptureActive, audioCaptureTabId } = await chrome.storage.session.get({
      audioCaptureActive: false,
      audioCaptureTabId: null
    });
    if (!audioCaptureActive) throw new Error("音频识别尚未启动，请先点击扩展图标开始");
    if (await chrome.offscreen.hasDocument()) {
      await sendToOffscreen({ type: "OFFSCREEN_RESUME" });
    }
    if (typeof audioCaptureTabId === "number") {
      await notifyCaptureState(audioCaptureTabId, true, false);
    }
    await setActionRunning();
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRuntimeRequest(message)) return false;
    const senderTabId = sender.tab?.id;
    const execute = async () => {
      try {
        const settings = await loadSettings();
        switch (message.type) {
          case "TEST_CONNECTION":
            await translate(settings, "hello", true);
            return { ok: true };
          case "SPACE_CHAT_AUTH":
            await storeChatAuth({
              spaceId: message.spaceId,
              mediaKey: message.mediaKey,
              chatToken: message.chatToken,
              endpoint: message.endpoint,
              accessToken: message.accessToken,
              startedAt: typeof message.startedAt === "number" ? message.startedAt : 0
            }, senderTabId);
            return { ok: true };
          case "START_CAPTION_STREAM":
            if (typeof senderTabId !== "number") throw new Error("无法确定字幕标签页");
            await startCaptionStream(senderTabId);
            return { ok: true };
          case "STOP_CAPTION_STREAM":
            await stopCaptionStream();
            return { ok: true };
          case "SPACE_CAPTION":
            return handleStreamCaption({
              id: message.id,
              text: message.text,
              username: message.username || void 0,
              displayName: message.displayName || void 0,
              timestamp: message.timestamp,
              offsetMs: 0
            });
          case "START_AUDIO_CAPTURE":
            await stopCaptionStream();
            await startAudioCapture(message.tabId, settings);
            return { ok: true };
          case "STOP_AUDIO_CAPTURE":
            await stopAudioCapture();
            return { ok: true };
          case "PAUSE_AUDIO_CAPTURE":
            await pauseAudioCapture();
            return { ok: true };
          case "RESUME_AUDIO_CAPTURE":
            await resumeAudioCapture();
            return { ok: true };
          case "OFFSCREEN_STATUS":
            await chrome.storage.session.set({
              audioCaptureActive: message.active,
              audioCapturePaused: message.paused,
              audioCaptureTabId: message.tabId,
              audioCaptureError: message.error
            });
            return { ok: true };
          case "STT_ERROR": {
            const contentMessage = {
              type: "AUDIO_TRANSLATION_ERROR",
              source: "",
              error: message.error
            };
            await sendToTab(message.tabId, contentMessage).catch(() => void 0);
            const { audioCaptureActive } = await chrome.storage.session.get("audioCaptureActive");
            if (!audioCaptureActive) {
              await setActionIdle();
              await notifyCaptureState(message.tabId, false, false);
            }
            return { ok: true };
          }
          case "STT_TRANSCRIPT": {
            const { audioCapturePaused } = await chrome.storage.session.get({
              audioCapturePaused: false
            });
            if (audioCapturePaused) return { ok: true };
            try {
              const translatedText = await translate(settings, message.text);
              const contentMessage = {
                type: "AUDIO_TRANSLATION",
                source: message.text,
                translation: translatedText,
                startedAt: message.startedAt,
                endedAt: message.endedAt
              };
              await sendToTab(message.tabId, contentMessage);
              return { ok: true, translation: translatedText };
            } catch (error) {
              const contentMessage = {
                type: "AUDIO_TRANSLATION_ERROR",
                source: message.text,
                error: readableError(error)
              };
              await sendToTab(message.tabId, contentMessage).catch(() => void 0);
              throw error;
            }
          }
          case "TRANSLATE": {
            const translatedText = await translate(settings, message.segment.text);
            return { ok: true, translation: translatedText };
          }
        }
      } catch (error) {
        return { ok: false, error: readableError(error) };
      }
    };
    if (message.type === "TRANSLATE" || message.type === "STT_TRANSCRIPT" || message.type === "SPACE_CAPTION") {
      const result = translationQueue.enqueue(execute);
      result.then(sendResponse);
    } else {
      execute().then(sendResponse);
    }
    return true;
  });
  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab.id || !tab.url || !/^https:\/\/(x|twitter)\.com\//.test(tab.url)) {
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setTitle({ title: "请先打开 X Spaces 标签页" });
      return;
    }
    try {
      const { audioCaptureActive } = await chrome.storage.session.get("audioCaptureActive");
      if (audioCaptureActive) {
        await stopAudioCapture();
        return;
      }
      const settings = await loadSettings();
      if (settings.inputMode === "captions") {
        await setActionIdle();
        await ensureContentScript(tab.id);
        await sendToTab(tab.id, { type: "SHOW_OVERLAY" });
        return;
      }
      if (!settings.sttApiKey.trim()) {
        await chrome.runtime.openOptionsPage();
        return;
      }
      await stopCaptionStream();
      await startAudioCapture(tab.id, settings);
    } catch (error) {
      const message = readableError(error);
      await chrome.action.setBadgeText({ text: "!" });
      await chrome.action.setBadgeBackgroundColor({ color: "#f4212e" });
      await chrome.action.setTitle({ title: `音频识别启动失败：${message}` });
      await ensureContentScript(tab.id).catch(() => void 0);
      await sendToTab(tab.id, {
        type: "AUDIO_TRANSLATION_ERROR",
        source: "",
        error: message
      }).catch(() => void 0);
    }
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "caption-stream") return;
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== CAPTION_ALARM) return;
    void syncCaptionStream();
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void captionSession().then((session) => {
      if (session.tabId === tabId) return stopCaptionStream();
    });
  });
  void captionSession().then((session) => {
    if (session.wanted) return syncCaptionStream();
  });
})();
