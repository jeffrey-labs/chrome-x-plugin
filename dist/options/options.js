(function() {
  "use strict";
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
  const form = document.querySelector("form");
  const status = document.querySelector("#status");
  const testButton = document.querySelector("#test");
  const testSttButton = document.querySelector("#testStt");
  const provider = document.querySelector("#provider");
  const openAISettings = document.querySelector("#openaiSettings");
  const sttSettings = document.querySelector("#sttSettings");
  const modeInputs = [...document.querySelectorAll('input[name="inputMode"]')];
  function selectedMode() {
    return modeInputs.find((input) => input.checked)?.value === "audio" ? "audio" : "captions";
  }
  const fields = {
    apiBaseUrl: document.querySelector("#apiBaseUrl"),
    apiKey: document.querySelector("#apiKey"),
    model: document.querySelector("#model"),
    targetLanguage: document.querySelector("#targetLanguage"),
    sttApiKey: document.querySelector("#sttApiKey"),
    sttModel: document.querySelector("#sttModel"),
    audioChunkSeconds: document.querySelector("#audioChunkSeconds")
  };
  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
  }
  function readForm() {
    return {
      inputMode: selectedMode(),
      provider: provider.value === "openai" ? "openai" : "google",
      apiBaseUrl: normalizeBaseUrl(fields.apiBaseUrl.value),
      apiKey: fields.apiKey.value.trim(),
      model: fields.model.value.trim(),
      targetLanguage: fields.targetLanguage.value.trim(),
      sttApiKey: fields.sttApiKey.value.trim(),
      sttModel: fields.sttModel.value.trim() || "whisper-large-v3-turbo",
      audioChunkSeconds: Number(fields.audioChunkSeconds.value)
    };
  }
  async function save() {
    const settings = readForm();
    if (!settings.targetLanguage) throw new Error("请填写目标语言代码");
    if (!Number.isFinite(settings.audioChunkSeconds) || settings.audioChunkSeconds < 2 || settings.audioChunkSeconds > 15) {
      throw new Error("音频分片时长必须在 2–15 秒之间");
    }
    if (settings.inputMode === "audio" && !settings.sttApiKey) {
      throw new Error("音频转文字模式需要填写 Groq API Key");
    }
    if (settings.provider === "openai" && (!settings.apiKey || !settings.model)) {
      throw new Error("请填写 OpenAI API Key 和模型");
    }
    if (settings.provider === "openai") {
      const granted = await chrome.permissions.request({
        origins: [originPattern(settings.apiBaseUrl)]
      });
      if (!granted) throw new Error("需要授权 API 域名才能发送翻译请求");
    }
    await chrome.storage.local.set(settings);
    if (settings.inputMode === "captions") {
      const request = { type: "STOP_AUDIO_CAPTURE" };
      await chrome.runtime.sendMessage(request).catch(() => void 0);
    }
  }
  function syncModeUI() {
    const usesAudio = selectedMode() === "audio";
    sttSettings.classList.toggle("hidden", !usesAudio);
    fields.sttApiKey.required = usesAudio;
  }
  function syncProviderUI() {
    const usesOpenAI = provider.value === "openai";
    openAISettings.classList.toggle("hidden", !usesOpenAI);
    fields.apiBaseUrl.required = usesOpenAI;
    fields.apiKey.required = usesOpenAI;
    fields.model.required = usesOpenAI;
  }
  provider.addEventListener("change", syncProviderUI);
  modeInputs.forEach((input) => input.addEventListener("change", syncModeUI));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      showStatus("正在保存…");
      await save();
      showStatus("设置已保存");
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "保存失败", true);
    }
  });
  testButton.addEventListener("click", async () => {
    testButton.disabled = true;
    try {
      showStatus("正在测试…");
      await save();
      const request = { type: "TEST_CONNECTION" };
      const response = await chrome.runtime.sendMessage(request);
      if (!response.ok) throw new Error(response.error);
      showStatus("连接成功");
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "连接失败", true);
    } finally {
      testButton.disabled = false;
    }
  });
  testSttButton.addEventListener("click", async () => {
    testSttButton.disabled = true;
    try {
      const settings = readForm();
      if (!settings.sttApiKey) throw new Error("请先填写 Groq API Key");
      showStatus("正在测试 Groq Key…");
      const response = await fetch(
        `https://api.groq.com/openai/v1/models/${encodeURIComponent(settings.sttModel)}`,
        { headers: { Authorization: `Bearer ${settings.sttApiKey}` } }
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = payload?.error?.message;
        throw new Error(detail || `Groq 请求失败（HTTP ${response.status}）`);
      }
      await chrome.storage.local.set(settings);
      showStatus("Groq Key 和模型可用");
    } catch (error) {
      showStatus(error instanceof Error ? error.message : "Groq 连接失败", true);
    } finally {
      testSttButton.disabled = false;
    }
  });
  loadSettings().then((settings) => {
    const values = { ...DEFAULT_SETTINGS, ...settings };
    provider.value = values.provider;
    modeInputs.forEach((input) => {
      input.checked = input.value === values.inputMode;
    });
    for (const [key, input] of Object.entries(fields)) {
      input.value = String(values[key]);
    }
    syncProviderUI();
    syncModeUI();
  });
})();
