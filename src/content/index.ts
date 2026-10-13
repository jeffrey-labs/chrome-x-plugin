import {
  CHAT_AUTH_MESSAGE_SOURCE,
  CHAT_AUTH_REQUEST_TYPE,
  spaceIdFromDocument
} from "../shared/chatman";
import { isSpaceContext } from "./caption-observer";
import {
  planModeTransition,
  shouldObserveCaptionsForState,
  TranslationOverlay
} from "./overlay";
import {
  formatSpeaker,
  resolveAudioSpeaker,
  SpeakerTimeline
} from "./speaker-detector";
import type {
  ContentMessage,
  RuntimeRequest
} from "../shared/messages";
import {
  isInvalidatedContext,
  sendUntilConnected,
  tryExtensionCall
} from "../shared/messages";
import { DEFAULT_SETTINGS, loadSettings, type InputMode } from "../shared/settings";

let active = true;
let onSpacePage = false;
let audioMode = false;
let audioPaused = false;
let streamRequested = false;
let captionPort: chrome.runtime.Port | null = null;
let inputMode: InputMode = DEFAULT_SETTINGS.inputMode;
let applyStoredMode = true;
const speakerTimeline = new SpeakerTimeline();

function syncSpeakerTimeline(): void {
  if (onSpacePage || audioMode) speakerTimeline.start();
  else speakerTimeline.stop();
}

function shouldObserveCaptions(): boolean {
  return shouldObserveCaptionsForState({
    active,
    audioMode,
    inputMode,
    onSpacePage
  });
}

function requestSpaceAuth(): void {
  window.postMessage({
    source: CHAT_AUTH_MESSAGE_SOURCE,
    type: CHAT_AUTH_REQUEST_TYPE,
    spaceId: spaceIdFromDocument(document, location.href)
  }, "*");
}

function syncCaptionPort(want: boolean): void {
  if (want && !captionPort) {
    tryExtensionCall(
      () => {
        captionPort = chrome.runtime.connect({ name: "caption-stream" });
        captionPort.onDisconnect.addListener(() => { captionPort = null; });
      },
      () => undefined
    );
  }
  if (!want && captionPort) {
    captionPort.disconnect();
    captionPort = null;
  }
}

function syncCaptionStream(): void {
  const want = shouldObserveCaptions();
  syncCaptionPort(want);
  if (want) requestSpaceAuth();
  if (want === streamRequested) return;
  streamRequested = want;
  sendRuntimeRequest({ type: want ? "START_CAPTION_STREAM" : "STOP_CAPTION_STREAM" });
}

document.querySelector("#x-spaces-translator-root")?.remove();

function sendRuntimeRequest(request: RuntimeRequest): void {
  void sendUntilConnected(() =>
    chrome.runtime.sendMessage(request) as Promise<{ ok?: boolean; error?: string } | undefined>
  ).then((response) => {
    if (request.type === "START_CAPTION_STREAM" && response?.ok === false && response.error) {
      overlay.setStatus(response.error);
    }
  }).catch(() => undefined);
}

function statusForState(): string {
  if (audioMode) return audioPaused || !active ? "音频已暂停" : "音频识别中";
  if (inputMode === "audio") return "音频转文字模式：点击扩展图标开始识别";
  return active ? "正在监听字幕数据流" : "已暂停";
}

const overlay = new TranslationOverlay({
  onToggle(nextActive) {
    active = nextActive;
    if (audioMode) {
      const request: RuntimeRequest = {
        type: nextActive ? "RESUME_AUDIO_CAPTURE" : "PAUSE_AUDIO_CAPTURE"
      };
      sendRuntimeRequest(request);
      audioPaused = !nextActive;
      overlay.setStatus(statusForState());
      return;
    }
    syncCaptionStream();
    overlay.setStatus(statusForState());
  },
  onClear() {
    overlay.setStatus(statusForState());
  },
  onClose() {
    active = false;
    if (audioMode) {
      const request: RuntimeRequest = { type: "STOP_AUDIO_CAPTURE" };
      tryExtensionCall(
        () => { sendRuntimeRequest(request); },
        () => undefined
      );
      audioMode = false;
      audioPaused = false;
    }
    syncCaptionStream();
    syncSpeakerTimeline();
  },
  onModeChange(nextMode) {
    if (nextMode === inputMode) return;
    applyStoredMode = false;
    const transition = planModeTransition(nextMode, audioMode);
    inputMode = transition.inputMode;
    active = true;
    if (transition.stopAudio) {
      const request: RuntimeRequest = { type: "STOP_AUDIO_CAPTURE" };
      sendRuntimeRequest(request);
    }
    if (nextMode === "captions") {
      audioMode = false;
      audioPaused = false;
    }
    overlay.setRunning(true, false);
    syncCaptionStream();
    syncSpeakerTimeline();
    overlay.setStatus(transition.status);
    persistInputMode(nextMode);
  }
});

function notifyExtensionInvalidated(pendingId?: string): void {
  active = false;
  streamRequested = false;
  sendRuntimeRequest({ type: "STOP_CAPTION_STREAM" });
  speakerTimeline.stop();
  if (pendingId) overlay.resolve(pendingId, "扩展已更新，请刷新 X 页面", true);
  overlay.setStatus("扩展已更新，请刷新 X 页面");
}

function persistInputMode(nextMode: InputMode): void {
  tryExtensionCall(
    () => {
      const result = chrome.storage?.local?.set({ inputMode: nextMode });
      void Promise.resolve(result).catch((error) => {
        if (isInvalidatedContext(error)) notifyExtensionInvalidated();
      });
    },
    (message) => {
      if (isInvalidatedContext(message)) notifyExtensionInvalidated();
    }
  );
}

overlay.mount();
overlay.setVisible(false);

chrome.runtime.onMessage.addListener((message: ContentMessage, _sender, sendResponse) => {
  if (message.type === "DEV_RELOAD_PAGE") {
    active = false;
    streamRequested = false;
    sendRuntimeRequest({ type: "STOP_CAPTION_STREAM" });
    speakerTimeline.stop();
    overlay.setStatus("开发版本已更新，正在刷新页面…");
    setTimeout(() => location.reload(), 500);
    return false;
  }
  if (message.type === "PING_TRANSLATOR") {
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "SHOW_OVERLAY") {
    active = true;
    audioMode = false;
    audioPaused = false;
    inputMode = "captions";
    overlay.setInputMode("captions");
    applyStoredMode = false;
    onSpacePage = isSpaceContext(location.pathname);
    overlay.reopen();
    overlay.setRunning(true, false);
    syncSpeakerTimeline();
    streamRequested = false;
    syncCaptionStream();
    overlay.setStatus(statusForState());
    overlay.setVisible(true);
    return false;
  }
  if (message.type === "CAPTION_STREAM_STATE") {
    if (audioMode || inputMode !== "captions") return false;
    if (message.error) overlay.setStatus(message.error);
    else if (message.waiting) overlay.setStatus("正在获取字幕数据流…");
    else overlay.setStatus(message.active ? "字幕数据流已连接" : statusForState());
    return false;
  }
  if (message.type === "AUDIO_CAPTURE_STATE") {
    audioMode = message.active;
    audioPaused = Boolean(message.paused);
    if (audioMode) {
      overlay.reopen();
      overlay.setRunning(!audioPaused, false);
      active = !audioPaused;
    } else {
      audioPaused = false;
      active = true;
      overlay.setRunning(true, false);
    }
    syncSpeakerTimeline();
    syncCaptionStream();
    overlay.setStatus(statusForState());
    return false;
  }
  if (message.type === "CAPTION_TRANSLATION" || message.type === "CAPTION_TRANSLATION_ERROR") {
    if (!active || audioMode || audioPaused) return false;
    overlay.setVisible(true);
    const id = crypto.randomUUID();
    overlay.addPending(id, message.source || "字幕", message.speaker, message.clock);
    if (message.type === "CAPTION_TRANSLATION") {
      overlay.resolve(id, message.translation);
      overlay.setStatus("字幕数据流已连接");
    } else {
      overlay.resolve(id, message.error, true);
      overlay.setStatus("翻译失败，请检查设置");
    }
    return false;
  }
  if (message.type !== "AUDIO_TRANSLATION" &&
    message.type !== "AUDIO_TRANSLATION_ERROR") return false;
  if (!active || audioPaused) return false;
  const id = crypto.randomUUID();
  if (message.type === "AUDIO_TRANSLATION_ERROR" && !message.source) overlay.reopen();
  else overlay.setVisible(true);
  const speaker = message.type === "AUDIO_TRANSLATION"
    ? resolveAudioSpeaker(speakerTimeline, message.startedAt, message.endedAt)
    : null;
  overlay.addPending(
    id,
    message.source || "音频识别",
    speaker ? formatSpeaker(speaker) : undefined
  );
  if (message.type === "AUDIO_TRANSLATION") {
    overlay.resolve(id, message.translation);
    overlay.setStatus(statusForState());
  } else {
    overlay.resolve(id, message.error, true);
    overlay.setStatus("音频识别失败");
  }
  return false;
});

function syncRoute(): void {
  const nextOnSpacePage = isSpaceContext(location.pathname);
  if (nextOnSpacePage === onSpacePage) return;
  onSpacePage = nextOnSpacePage;
  syncSpeakerTimeline();
  syncCaptionStream();
  if (!audioMode) overlay.setVisible(onSpacePage);
  if (onSpacePage || audioMode) overlay.setStatus(statusForState());
}

syncRoute();
setInterval(syncRoute, 750);
setInterval(() => {
  if (shouldObserveCaptions()) requestSpaceAuth();
}, 4000);

void loadSettings().then((settings) => {
  if (applyStoredMode) {
    inputMode = settings.inputMode;
    overlay.setInputMode(inputMode);
  }
  syncCaptionStream();
  if (onSpacePage) overlay.setStatus(statusForState());
}).catch((error) => {
  if (isInvalidatedContext(error)) notifyExtensionInvalidated();
});

tryExtensionCall(
  () => {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes.inputMode) return;
      inputMode = changes.inputMode.newValue === "audio" ? "audio" : "captions";
      overlay.setInputMode(inputMode);
      syncCaptionStream();
      overlay.setStatus(statusForState());
    });
  },
  (message) => {
    if (isInvalidatedContext(message)) notifyExtensionInvalidated();
  }
);
