import {
  isRuntimeRequest,
  sendUntilConnected,
  SerialTaskQueue,
  type ContentMessage,
  type RuntimeResponse
} from "../shared/messages";
import { googleTranslateUrl, parseGoogleTranslation } from "../shared/google";
import { parseTranslationResponse } from "../shared/openai";
import { chatCompletionsUrl, loadSettings, originPattern, type Settings } from "../shared/settings";
import {
  canConnectChat,
  emptySpaceChatAuth,
  formatCaptionClock,
  formatChatmanSpeaker,
  mergeSpaceChatAuth,
  type ChatmanCaption,
  type SpaceChatAuth
} from "../shared/chatman";
import { CaptionStreamClient, type CaptionStreamState } from "./caption-stream";
import { installPscpOriginRules } from "./pscp-headers";
import { startDevReloadClient } from "./dev-reload";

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

async function requestOpenAI(
  settings: Settings,
  userContent: string,
  testOnly = false
): Promise<string> {
  if (!settings.apiKey.trim()) throw new Error("请先在扩展设置中填写 API Key");

  const permitted = await chrome.permissions.contains({
    origins: [originPattern(settings.apiBaseUrl)]
  });
  if (!permitted) throw new Error("尚未授权访问 API 域名，请在扩展设置中重新保存");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    let lastError: Error | null = null;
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
            max_tokens: testOnly ? 8 : 1000,
            messages: [
              {
                role: "system",
                content: testOnly
                  ? "Reply with OK only."
                  : `你是实时字幕翻译器。将用户提供的字幕准确、简洁地翻译为${settings.targetLanguage}。保留人名、链接和语气，只输出译文，不解释。`
              },
              { role: "user", content: userContent }
            ]
          }),
          signal: controller.signal
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          const detail = (payload as { error?: { message?: string } } | null)?.error?.message;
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

async function requestGoogle(settings: Settings, text: string): Promise<string> {
  const targetLanguage = /^[a-z]{2}(?:-[A-Z]{2})?$/.test(settings.targetLanguage)
    ? settings.targetLanguage
    : "zh-CN";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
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

async function translate(settings: Settings, text: string, testOnly = false): Promise<string> {
  return settings.provider === "google"
    ? requestGoogle(settings, text)
    : requestOpenAI(settings, text, testOnly);
}

function readableError(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "翻译请求超时";
  return error instanceof Error ? error.message : "未知错误";
}

async function pingOffscreen(): Promise<void> {
  await sendUntilConnected(async () => {
    const response = await chrome.runtime.sendMessage({ type: "OFFSCREEN_PING" }) as
      { ok?: boolean } | undefined;
    if (!response?.ok) {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    }
    return response;
  });
}

async function sendToOffscreen(message: Record<string, unknown>): Promise<void> {
  await sendUntilConnected(() => chrome.runtime.sendMessage(message));
}

async function pingContentScript(tabId: number): Promise<boolean> {
  const response = await chrome.tabs.sendMessage(tabId, {
    type: "PING_TRANSLATOR"
  } satisfies ContentMessage) as { ok?: boolean } | undefined;
  return Boolean(response?.ok);
}

async function ensureOffscreenDocument(): Promise<void> {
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

async function ensureContentScript(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["intercept.js"],
    world: "MAIN"
  }).catch(() => undefined);
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["intercept-bridge.js"]
  }).catch(() => undefined);
  try {
    if (await pingContentScript(tabId)) return;
  } catch {
    // The tab was already open when the extension was installed or reloaded.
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

async function captionSession(): Promise<{
  wanted: boolean;
  tabId: number | null;
  auth: SpaceChatAuth;
}> {
  const stored = await chrome.storage.session.get({
    captionStreamWanted: false,
    captionStreamTabId: null,
    captionStreamAuth: emptySpaceChatAuth()
  });
  return {
    wanted: Boolean(stored.captionStreamWanted),
    tabId: typeof stored.captionStreamTabId === "number" ? stored.captionStreamTabId : null,
    auth: mergeSpaceChatAuth(emptySpaceChatAuth(), stored.captionStreamAuth as Partial<SpaceChatAuth>)
  };
}

async function setCaptionKeepAlive(enabled: boolean): Promise<void> {
  if (enabled) await chrome.alarms.create(CAPTION_ALARM, { periodInMinutes: 0.5 });
  else await chrome.alarms.clear(CAPTION_ALARM);
}

async function notifyCaptionStreamState(state: CaptionStreamState): Promise<void> {
  const { tabId } = await captionSession();
  if (typeof tabId !== "number") return;
  await sendToTab(tabId, {
    type: "CAPTION_STREAM_STATE",
    active: state.active,
    waiting: state.waiting,
    error: state.error
  }).catch(() => undefined);
}

const recentCaptions = new Map<string, number>();

function shouldSkipCaption(caption: ChatmanCaption): boolean {
  const key = caption.id || `${caption.username ?? ""}:${caption.text}`;
  const now = Date.now();
  const last = recentCaptions.get(key);
  if (last && now - last < 4000) return true;
  recentCaptions.set(key, now);
  if (recentCaptions.size > 300) {
    for (const [item, at] of recentCaptions) {
      if (now - at > 60_000) recentCaptions.delete(item);
    }
  }
  return false;
}

async function handleStreamCaption(caption: ChatmanCaption): Promise<RuntimeResponse> {
  const { wanted, tabId } = await captionSession();
  if (!wanted || typeof tabId !== "number" || shouldSkipCaption(caption)) return { ok: true };
  const settings = await loadSettings();
  const speaker = formatChatmanSpeaker(caption);
  const clock = caption.offsetMs ? formatCaptionClock(caption.offsetMs) : undefined;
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
    }).catch(() => undefined);
    return { ok: false, error: readableError(error) };
  }
}

async function syncCaptionStream(): Promise<void> {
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

async function startCaptionStream(tabId: number): Promise<void> {
  await chrome.storage.session.set({
    captionStreamWanted: true,
    captionStreamTabId: tabId
  });
  await syncCaptionStream();
}

async function stopCaptionStream(): Promise<void> {
  await chrome.storage.session.set({ captionStreamWanted: false });
  captionStream.stop();
  await setCaptionKeepAlive(false);
}

async function storeChatAuth(auth: SpaceChatAuth, tabId?: number): Promise<void> {
  const current = await captionSession();
  const nextAuth = mergeSpaceChatAuth(current.auth, auth);
  await chrome.storage.session.set({
    captionStreamAuth: nextAuth,
    ...(typeof tabId === "number" ? { captionStreamTabId: tabId } : {})
  });
  if (current.wanted) await syncCaptionStream();
}

async function sendToTab(tabId: number, message: ContentMessage): Promise<void> {
  await sendUntilConnected(() => chrome.tabs.sendMessage(tabId, message));
}

async function notifyCaptureState(tabId: number, active: boolean, paused = false): Promise<void> {
  await sendToTab(tabId, {
    type: "AUDIO_CAPTURE_STATE",
    active,
    paused
  }).catch(() => undefined);
}

async function setActionRunning(): Promise<void> {
  await chrome.action.setBadgeText({ text: "ON" });
  await chrome.action.setBadgeBackgroundColor({ color: "#1d9bf0" });
  await chrome.action.setTitle({ title: "点击停止 X Spaces 音频翻译" });
}

async function setActionPaused(): Promise<void> {
  await chrome.action.setBadgeText({ text: "||" });
  await chrome.action.setBadgeBackgroundColor({ color: "#ffad1f" });
  await chrome.action.setTitle({ title: "已暂停，点击停止；浮窗可点“开始”继续" });
}

async function setActionIdle(): Promise<void> {
  await chrome.action.setBadgeText({ text: "" });
  await chrome.action.setTitle({ title: "点击开始 X Spaces 音频翻译" });
}

async function startAudioCapture(tabId: number, settings: Settings): Promise<void> {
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

async function stopAudioCapture(): Promise<void> {
  const { audioCaptureTabId } = await chrome.storage.session.get("audioCaptureTabId");
  if (await chrome.offscreen.hasDocument()) {
    await sendToOffscreen({ type: "OFFSCREEN_STOP" }).catch(() => undefined);
  }
  if (typeof audioCaptureTabId === "number") {
    await notifyCaptureState(audioCaptureTabId, false, false);
  }
  await setActionIdle();
}

async function pauseAudioCapture(): Promise<void> {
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

async function resumeAudioCapture(): Promise<void> {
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

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isRuntimeRequest(message)) return false;

  const senderTabId = sender.tab?.id;
  const execute = async (): Promise<RuntimeResponse> => {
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
            username: message.username || undefined,
            displayName: message.displayName || undefined,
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
          const contentMessage: ContentMessage = {
            type: "AUDIO_TRANSLATION_ERROR",
            source: "",
            error: message.error
          };
          await sendToTab(message.tabId, contentMessage).catch(() => undefined);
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
            const contentMessage: ContentMessage = {
              type: "AUDIO_TRANSLATION",
              source: message.text,
              translation: translatedText,
              startedAt: message.startedAt,
              endedAt: message.endedAt
            };
            await sendToTab(message.tabId, contentMessage);
            return { ok: true, translation: translatedText };
          } catch (error) {
            const contentMessage: ContentMessage = {
              type: "AUDIO_TRANSLATION_ERROR",
              source: message.text,
              error: readableError(error)
            };
            await sendToTab(message.tabId, contentMessage).catch(() => undefined);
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

  if (
    message.type === "TRANSLATE" ||
    message.type === "STT_TRANSCRIPT" ||
    message.type === "SPACE_CAPTION"
  ) {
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
    await ensureContentScript(tab.id).catch(() => undefined);
    await sendToTab(tab.id, {
      type: "AUDIO_TRANSLATION_ERROR",
      source: "",
      error: message
    }).catch(() => undefined);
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
