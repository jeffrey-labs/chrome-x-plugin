(function() {
  "use strict";
  function canQueueAudioChunk(pending, limit = 3) {
    return pending < limit;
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
  let mediaStream = null;
  let recorder = null;
  let audioContext = null;
  let segmentTimer = null;
  let active = false;
  let paused = false;
  let activeTabId = null;
  let chunkSeconds = 5;
  let sttApiKey = "";
  let sttModel = "whisper-large-v3-turbo";
  let transcriptionQueue = Promise.resolve();
  let pendingTranscriptions = 0;
  let captureGeneration = 0;
  async function sendToServiceWorker(message) {
    await sendUntilConnected(() => chrome.runtime.sendMessage(message));
  }
  async function updateStatus(error = "") {
    await sendToServiceWorker({
      type: "OFFSCREEN_STATUS",
      active,
      paused,
      tabId: activeTabId,
      error
    });
  }
  async function transcribe(blob, tabId, startedAt, endedAt, generation) {
    if (blob.size < 1e3 || !active || paused || generation !== captureGeneration) return;
    try {
      if (!sttApiKey.trim()) throw new Error("请先在设置页填写 Groq API Key");
      const form = new FormData();
      form.append("file", blob, "x-space.webm");
      form.append("model", sttModel || "whisper-large-v3-turbo");
      form.append("response_format", "json");
      const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${sttApiKey}` },
        body: form
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.error?.message;
        throw new Error(detail || `Groq STT 请求失败（HTTP ${response.status}）`);
      }
      const text = payload?.text;
      if (typeof text === "string" && text.trim() && active && !paused && generation === captureGeneration && activeTabId === tabId) {
        await sendToServiceWorker({
          type: "STT_TRANSCRIPT",
          text: text.trim(),
          tabId,
          startedAt,
          endedAt
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "语音识别失败";
      await updateStatus(message);
      await sendToServiceWorker({ type: "STT_ERROR", error: message, tabId });
    }
  }
  function startSegment(durationSeconds, generation) {
    if (!active || paused || !mediaStream || generation !== captureGeneration) return;
    const preferredMime = "audio/webm;codecs=opus";
    recorder = MediaRecorder.isTypeSupported(preferredMime) ? new MediaRecorder(mediaStream, { mimeType: preferredMime }) : new MediaRecorder(mediaStream);
    const chunks = [];
    const startedAt = Date.now();
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      if (segmentTimer) clearTimeout(segmentTimer);
      segmentTimer = null;
      const endedAt = Date.now();
      const blob = new Blob(chunks, { type: recorder?.mimeType || "audio/webm" });
      const tabId = activeTabId;
      if (active && !paused && generation === captureGeneration) {
        startSegment(durationSeconds, generation);
      }
      if (tabId !== null && !paused && generation === captureGeneration && canQueueAudioChunk(pendingTranscriptions)) {
        pendingTranscriptions += 1;
        const run = () => transcribe(blob, tabId, startedAt, endedAt, generation);
        transcriptionQueue = transcriptionQueue.then(run, run).finally(() => {
          pendingTranscriptions = Math.max(0, pendingTranscriptions - 1);
        });
      }
    };
    recorder.start();
    segmentTimer = setTimeout(() => {
      if (recorder?.state === "recording") recorder.stop();
    }, durationSeconds * 1e3);
  }
  async function pauseCapture() {
    if (!active || paused) return;
    paused = true;
    captureGeneration += 1;
    if (segmentTimer) clearTimeout(segmentTimer);
    segmentTimer = null;
    if (recorder?.state === "recording") recorder.stop();
    recorder = null;
    await updateStatus();
  }
  async function resumeCapture() {
    if (!active || !paused || !mediaStream) return;
    paused = false;
    captureGeneration += 1;
    await updateStatus();
    startSegment(chunkSeconds, captureGeneration);
  }
  async function stopCapture() {
    active = false;
    paused = false;
    captureGeneration += 1;
    if (segmentTimer) clearTimeout(segmentTimer);
    segmentTimer = null;
    if (recorder?.state === "recording") recorder.stop();
    recorder = null;
    mediaStream?.getTracks().forEach((track) => track.stop());
    mediaStream = null;
    await audioContext?.close().catch(() => void 0);
    audioContext = null;
    activeTabId = null;
    await updateStatus();
  }
  async function startCapture(message) {
    await stopCapture();
    try {
      if (!message.sttApiKey.trim()) throw new Error("请先在设置页填写 Groq API Key");
      sttApiKey = message.sttApiKey;
      sttModel = message.sttModel || "whisper-large-v3-turbo";
      chunkSeconds = Math.min(15, Math.max(2, message.audioChunkSeconds || 5));
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: message.streamId
          }
        },
        video: false
      });
      audioContext = new AudioContext();
      audioContext.createMediaStreamSource(mediaStream).connect(audioContext.destination);
      await audioContext.resume();
      active = true;
      paused = false;
      activeTabId = message.tabId;
      captureGeneration += 1;
      await updateStatus();
      startSegment(chunkSeconds, captureGeneration);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "无法捕获标签页音频";
      active = false;
      paused = false;
      activeTabId = null;
      await updateStatus(detail);
      await sendToServiceWorker({ type: "STT_ERROR", error: detail, tabId: message.tabId });
    }
  }
  chrome.runtime.onMessage.addListener((incoming, _sender, sendResponse) => {
    if (incoming.type === "OFFSCREEN_PING") {
      sendResponse({ ok: true });
      return false;
    }
    if (incoming.type === "OFFSCREEN_START") {
      void startCapture(incoming);
    } else if (incoming.type === "OFFSCREEN_STOP") {
      void stopCapture();
    } else if (incoming.type === "OFFSCREEN_PAUSE") {
      void pauseCapture();
    } else if (incoming.type === "OFFSCREEN_RESUME") {
      void resumeCapture();
    }
    return false;
  });
})();
