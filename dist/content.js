(function() {
  "use strict";
  const CHAT_AUTH_MESSAGE_SOURCE = "x-spaces-translator";
  const CHAT_AUTH_REQUEST_TYPE = "REQUEST_SPACE_AUTH";
  function spaceIdFromUrl(url) {
    const match = url.match(/\/i\/(?:spaces|broadcasts)\/([A-Za-z0-9]+)/i);
    return match?.[1] ?? "";
  }
  function spaceIdFromDocument(root, pageUrl = "") {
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
  const SPACE_CONTEXT_SELECTORS = [
    '[data-testid="captionContainer"]',
    '[data-testid="captionText"]',
    '[data-testid="spaceSpeakers"]',
    '[data-testid="Space"]',
    '[data-testid="SpaceBar"]',
    '[data-testid="SpaceDock"]',
    '[data-testid*="showCaption" i]',
    '[data-testid*="hideCaption" i]',
    '[data-testid*="Caption" i]',
    '[aria-label*="caption" i]',
    '[aria-label*="字幕"]',
    '[aria-label*="Hide caption" i]',
    '[aria-label*="Show caption" i]'
  ].join(", ");
  const PROFILE_SELECTORS = [
    '[data-testid="HoverCard"]',
    '[data-testid="UserCell"]',
    '[data-testid="UserDescription"]',
    '[data-testid="UserName"]',
    '[data-testid="UserProfileHeader_Items"]'
  ].join(", ");
  function isSpaceContext(pathname, root = document) {
    return /^\/i\/(?:spaces|broadcasts)\/[^/]+/.test(pathname) || Boolean(root.querySelector(SPACE_CONTEXT_SELECTORS));
  }
  function shouldObserveCaptionsForState(state) {
    return state.active && !state.audioMode && state.inputMode === "captions" && state.onSpacePage;
  }
  function planModeTransition(nextMode, audioActive) {
    if (nextMode === "captions") {
      return {
        inputMode: "captions",
        observeCaptions: true,
        stopAudio: audioActive,
        status: "正在监听字幕数据流"
      };
    }
    return {
      inputMode: "audio",
      observeCaptions: false,
      stopAudio: false,
      status: "音频模式已选择，请点击浏览器工具栏扩展图标开始"
    };
  }
  function formatSourceLine(source, speaker, clock) {
    const line = speaker ? `${speaker}：${source}` : source;
    return clock ? `${clock} | ${line}` : line;
  }
  class TranslationOverlay {
    host = document.createElement("div");
    shadow = this.host.attachShadow({ mode: "closed" });
    list;
    status;
    toggle;
    panel;
    dockFab;
    active = true;
    sourceFontSize = 12;
    translationFontSize = 14;
    savedGeometry = null;
    dockRestoreGeometry = null;
    docked = false;
    fabMoved = false;
    dismissed = false;
    constructor(handlers) {
      this.host.id = "x-spaces-translator-root";
      this.shadow.innerHTML = `
      <style>
        :host { all: initial }
        .panel { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
          z-index: 2147483647; width: min(680px, calc(100vw - 40px)); height:min(420px, 55vh);
          min-width:320px; min-height:150px; max-width:calc(100vw - 16px); max-height:calc(100vh - 16px);
          display:flex; resize:both; overflow:hidden;
          flex-direction: column; color: #f7f9f9; background: rgba(15,20,25,.94);
          border: 1px solid #536471; border-radius: 14px; box-shadow: 0 8px 28px #0008;
          font: 14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
          --source-size:12px; --translation-size:14px; }
        header { display:flex; align-items:center; gap:6px; padding:10px 12px; border-bottom:1px solid #38444d;
          cursor:move; user-select:none }
        strong { margin-right:auto } button { color:#f7f9f9; background:#263340; border:0;
          border-radius:999px; padding:5px 10px; cursor:pointer } button:hover { background:#3a4b59 }
        .window-button { min-width:30px; padding:5px 8px }
        .font-controls { display:flex; align-items:center; flex-wrap:wrap; gap:7px; padding:7px 12px;
          color:#8b98a5; border-bottom:1px solid #38444d; font-size:12px }
        .font-controls button { padding:3px 9px }
        .mode-controls { display:flex; gap:6px; padding:7px 12px; border-bottom:1px solid #38444d }
        .mode-controls button { flex:1; color:#8b98a5; background:#192734 }
        .mode-controls button.active { color:#fff; background:#1d9bf0; font-weight:600 }
        .list { flex:1; min-height:0; overflow:auto; padding:8px 12px }
        .empty { color:#8b98a5; padding:10px 0 }
        article { padding:8px 0; border-bottom:1px solid #2f3336 } article:last-child { border:0 }
        .source { color:#c7d1d8; font-size:var(--source-size); margin-bottom:3px;
          white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word }
        .translation { font-size:var(--translation-size); white-space:pre-wrap;
          overflow-wrap:anywhere; word-break:break-word } .error { color:#f4212e }
        footer { color:#8b98a5; padding:6px 12px; font-size:11px; border-top:1px solid #38444d }
        .panel[hidden] { display:none !important }
        .dock-fab { position:fixed; z-index:2147483647; width:52px; height:52px; padding:0;
          right:16px; border-radius:50%; background:#1d9bf0; color:#fff; font:600 18px/1
          -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; box-shadow:0 8px 24px #0008;
          display:flex; align-items:center; justify-content:center; cursor:pointer; user-select:none }
        .dock-fab[hidden] { display:none !important }
        .dock-fab:hover { background:#1a8cd8 }
        .dock-fab.unread::after { content:""; position:absolute; top:4px; right:4px; width:10px;
          height:10px; border-radius:50%; background:#f4212e; border:2px solid #0f1419 }
        @media (max-width:520px) {
          .panel { width:calc(100vw - 16px); left:8px; top:8px; transform:none }
          header { flex-wrap:wrap }
        }
      </style>
      <section class="panel">
        <header><strong>X Spaces 中文翻译</strong>
          <button data-action="toggle">暂停</button>
          <button data-action="clear">清空</button>
          <button class="window-button" data-action="minimize" title="收起到右侧">—</button>
          <button class="window-button" data-action="maximize" title="最大化">□</button>
          <button class="window-button" data-action="close" title="关闭">×</button>
        </header>
        <div class="mode-controls">
          <button data-mode="captions" class="active">字幕识别</button>
          <button data-mode="audio">音频识别</button>
        </div>
        <div class="font-controls">
          <span>原文</span><button data-font="source-down">A−</button><button data-font="source-up">A+</button>
          <span>译文</span><button data-font="translation-down">A−</button><button data-font="translation-up">A+</button>
        </div>
        <div class="list"><div class="empty">等待 X Spaces 字幕…</div></div>
        <footer>正在监听字幕数据流</footer>
      </section>
      <button class="dock-fab" type="button" hidden title="展开翻译窗" aria-label="展开翻译窗">译</button>`;
      this.panel = this.shadow.querySelector(".panel");
      this.dockFab = this.shadow.querySelector(".dock-fab");
      this.list = this.shadow.querySelector(".list");
      this.status = this.shadow.querySelector("footer");
      this.toggle = this.shadow.querySelector('[data-action="toggle"]');
      this.toggle.addEventListener("click", () => {
        this.setRunning(!this.active, true);
        handlers.onToggle(this.active);
      });
      this.shadow.querySelectorAll("[data-mode]").forEach((button) => {
        button.addEventListener("click", () => {
          const mode = button.dataset.mode === "audio" ? "audio" : "captions";
          this.setInputMode(mode);
          handlers.onModeChange(mode);
        });
      });
      this.shadow.querySelector('[data-action="clear"]')?.addEventListener("click", () => {
        this.clear();
        handlers.onClear();
      });
      this.shadow.querySelector('[data-action="minimize"]')?.addEventListener("click", () => {
        this.dockToRight();
      });
      this.dockFab.addEventListener("click", () => {
        if (this.fabMoved) {
          this.fabMoved = false;
          return;
        }
        this.undock();
      });
      this.shadow.querySelector('[data-action="maximize"]')?.addEventListener("click", () => {
        this.toggleMaximize();
      });
      this.shadow.querySelector('[data-action="close"]')?.addEventListener("click", () => {
        this.dismissed = true;
        this.host.style.display = "none";
        if (this.active) {
          this.setRunning(false, false);
        }
        handlers.onClose();
      });
      this.shadow.querySelectorAll("[data-font]").forEach((button) => {
        button.addEventListener("click", () => this.adjustFont(button.dataset.font ?? ""));
      });
      this.setupDragging();
      this.setupFabDragging();
      window.addEventListener("resize", () => this.keepInViewport());
    }
    adjustFont(action) {
      if (action.startsWith("source")) {
        this.sourceFontSize = Math.min(32, Math.max(
          9,
          this.sourceFontSize + (action.endsWith("up") ? 1 : -1)
        ));
        this.panel.style.setProperty("--source-size", `${this.sourceFontSize}px`);
      } else {
        this.translationFontSize = Math.min(40, Math.max(
          10,
          this.translationFontSize + (action.endsWith("up") ? 1 : -1)
        ));
        this.panel.style.setProperty("--translation-size", `${this.translationFontSize}px`);
      }
    }
    setupDragging() {
      const header = this.shadow.querySelector("header");
      header.addEventListener("pointerdown", (event) => {
        if (event.target.closest("button") || this.savedGeometry) return;
        const rect = this.panel.getBoundingClientRect();
        const offsetX = event.clientX - rect.left;
        const offsetY = event.clientY - rect.top;
        header.setPointerCapture(event.pointerId);
        const move = (moveEvent) => {
          const left = Math.min(
            window.innerWidth - Math.min(this.panel.offsetWidth, 80),
            Math.max(0, moveEvent.clientX - offsetX)
          );
          const top = Math.min(
            window.innerHeight - Math.min(this.panel.offsetHeight, 45),
            Math.max(0, moveEvent.clientY - offsetY)
          );
          Object.assign(this.panel.style, {
            left: `${left}px`,
            top: `${top}px`,
            right: "",
            bottom: "",
            transform: "none"
          });
        };
        const end = () => {
          header.removeEventListener("pointermove", move);
          header.removeEventListener("pointerup", end);
          header.removeEventListener("pointercancel", end);
        };
        header.addEventListener("pointermove", move);
        header.addEventListener("pointerup", end);
        header.addEventListener("pointercancel", end);
      });
    }
    toggleMaximize() {
      const button = this.shadow.querySelector('[data-action="maximize"]');
      if (this.savedGeometry) {
        Object.assign(this.panel.style, this.savedGeometry);
        this.savedGeometry = null;
        button.textContent = "□";
        button.title = "最大化";
        return;
      }
      const rect = this.panel.getBoundingClientRect();
      this.savedGeometry = {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        right: "",
        bottom: "",
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "calc(100vh - 16px)",
        transform: "none"
      };
      Object.assign(this.panel.style, {
        left: "8px",
        top: "8px",
        right: "8px",
        bottom: "8px",
        width: "auto",
        height: "auto",
        maxWidth: "none",
        maxHeight: "none",
        transform: "none"
      });
      button.textContent = "❐";
      button.title = "还原";
    }
    snapshotGeometry(element) {
      const rect = element.getBoundingClientRect();
      return {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        right: "",
        bottom: "",
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        maxWidth: "calc(100vw - 16px)",
        maxHeight: "calc(100vh - 16px)",
        transform: "none"
      };
    }
    dockToRight() {
      if (this.docked) return;
      this.dockRestoreGeometry = this.snapshotGeometry(this.panel);
      const fabSize = 52;
      const preferredTop = this.panel.getBoundingClientRect().top;
      const top = Math.max(8, Math.min(preferredTop, window.innerHeight - fabSize - 8));
      this.docked = true;
      this.panel.hidden = true;
      this.dockFab.hidden = false;
      this.dockFab.classList.remove("unread");
      Object.assign(this.dockFab.style, {
        top: `${top}px`,
        right: "16px",
        left: "",
        bottom: ""
      });
    }
    undock() {
      if (!this.docked) return;
      this.docked = false;
      this.fabMoved = false;
      this.dockFab.hidden = true;
      this.dockFab.classList.remove("unread");
      this.panel.hidden = false;
      if (this.dockRestoreGeometry) {
        Object.assign(this.panel.style, this.dockRestoreGeometry);
        this.dockRestoreGeometry = null;
      }
      this.keepInViewport();
    }
    setupFabDragging() {
      this.dockFab.addEventListener("pointerdown", (event) => {
        const rect = this.dockFab.getBoundingClientRect();
        const offsetY = event.clientY - rect.top;
        const startY = event.clientY;
        this.fabMoved = false;
        this.dockFab.setPointerCapture(event.pointerId);
        const move = (moveEvent) => {
          if (Math.abs(moveEvent.clientY - startY) > 4) this.fabMoved = true;
          if (!this.fabMoved) return;
          const top = Math.min(
            window.innerHeight - this.dockFab.offsetHeight - 8,
            Math.max(8, moveEvent.clientY - offsetY)
          );
          Object.assign(this.dockFab.style, {
            top: `${top}px`,
            right: "16px",
            left: "",
            bottom: ""
          });
        };
        const end = () => {
          this.dockFab.removeEventListener("pointermove", move);
          this.dockFab.removeEventListener("pointerup", end);
          this.dockFab.removeEventListener("pointercancel", end);
        };
        this.dockFab.addEventListener("pointermove", move);
        this.dockFab.addEventListener("pointerup", end);
        this.dockFab.addEventListener("pointercancel", end);
      });
    }
    keepInViewport() {
      if (this.host.style.display === "none") return;
      if (this.docked) {
        const rect2 = this.dockFab.getBoundingClientRect();
        const top = Math.max(8, Math.min(rect2.top, window.innerHeight - rect2.height - 8));
        Object.assign(this.dockFab.style, {
          top: `${top}px`,
          right: "16px",
          left: "",
          bottom: ""
        });
        return;
      }
      if (this.savedGeometry) return;
      const rect = this.panel.getBoundingClientRect();
      if (rect.right <= window.innerWidth && rect.bottom <= window.innerHeight && rect.left >= 0 && rect.top >= 0) return;
      Object.assign(this.panel.style, {
        left: `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`,
        top: `${Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))}px`,
        transform: "none"
      });
    }
    mount() {
      document.documentElement.append(this.host);
    }
    isActive() {
      return this.active;
    }
    setRunning(running, updateStatus = true) {
      this.active = running;
      this.toggle.textContent = running ? "暂停" : "开始";
      if (updateStatus) this.setStatus(running ? "正在监听" : "已暂停");
    }
    setInputMode(mode) {
      this.shadow.querySelectorAll("[data-mode]").forEach((button) => {
        button.classList.toggle("active", button.dataset.mode === mode);
        button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
      });
      this.host.dataset.inputMode = mode;
    }
    setVisible(visible) {
      if (visible && this.dismissed) return;
      this.host.style.display = visible ? "" : "none";
    }
    reopen() {
      this.dismissed = false;
      this.host.style.display = "";
      if (this.docked) this.undock();
    }
    addPending(id, source, speaker, clock) {
      this.list.querySelector(".empty")?.remove();
      const row = document.createElement("article");
      row.dataset.id = id;
      if (speaker) row.dataset.speaker = speaker;
      if (clock) row.dataset.clock = clock;
      const sourceElement = document.createElement("div");
      sourceElement.className = "source";
      sourceElement.textContent = formatSourceLine(source, speaker, clock);
      const translation = document.createElement("div");
      translation.className = "translation";
      translation.textContent = "翻译中…";
      row.append(sourceElement, translation);
      this.list.append(row);
      while (this.list.children.length > 30) this.list.firstElementChild?.remove();
      this.list.scrollTop = this.list.scrollHeight;
      if (this.docked) this.dockFab.classList.add("unread");
    }
    resolve(id, text, error = false) {
      const row = this.list.querySelector(`[data-id="${CSS.escape(id)}"]`);
      const target = row?.querySelector(".translation");
      if (!target || !(row instanceof HTMLElement)) return;
      const speaker = error ? void 0 : row.dataset.speaker;
      target.textContent = formatSourceLine(text, speaker);
      target.classList.toggle("error", error);
    }
    setStatus(text) {
      this.status.textContent = text;
    }
    clear() {
      this.list.replaceChildren();
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "等待 X Spaces 字幕…";
      this.list.append(empty);
    }
  }
  const AVATAR_SELECTOR = '[data-testid^="UserAvatar-Container-"]';
  const SPEAKING_LABEL = /speaking|is talking|正在讲话|正在说话|正在发言/i;
  const ROLE_LABELS = /* @__PURE__ */ new Set([
    "host",
    "co-host",
    "cohost",
    "speaker",
    "listener",
    "you",
    "主持人",
    "联合主持人",
    "发言人",
    "演讲者",
    "听众",
    "你"
  ]);
  function handleFromAvatar(avatar) {
    return (avatar.getAttribute("data-testid") ?? "").replace("UserAvatar-Container-", "").trim();
  }
  function participantTile(avatar) {
    let tile = avatar;
    for (let depth = 0; depth < 5 && tile.parentElement; depth += 1) {
      const parent = tile.parentElement;
      if (parent.querySelectorAll(AVATAR_SELECTOR).length > 1) break;
      tile = parent;
    }
    return tile;
  }
  function speakerFromTile(tile, handle, caption = null) {
    if (!handle) return null;
    const lines = [...tile.querySelectorAll("*")].filter(
      (element) => element.children.length === 0 && (!caption || element !== caption && !caption.contains(element))
    ).map((element) => (element.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    const name = lines.find(
      (line) => !line.startsWith("@") && !ROLE_LABELS.has(line.toLowerCase()) && line.length <= 50 && line.split(" ").length <= 4
    );
    return { name: name ?? handle, handle };
  }
  function hasRunningAnimation(element) {
    const animationName = getComputedStyle(element).animationName;
    return Boolean(animationName) && animationName !== "none";
  }
  function isSpeaking(tile) {
    const labelled = [tile, ...tile.querySelectorAll("[aria-label]")];
    if (labelled.some((element) => SPEAKING_LABEL.test(element.getAttribute("aria-label") ?? ""))) {
      return true;
    }
    return [tile, ...tile.querySelectorAll("*")].slice(0, 40).some(hasRunningAnimation);
  }
  function participantAvatars(root) {
    return [...root.querySelectorAll(AVATAR_SELECTOR)].filter((avatar) => !avatar.closest(`article, ${PROFILE_SELECTORS}, #x-spaces-translator-root`));
  }
  function detectActiveSpeaker(root = document) {
    for (const avatar of participantAvatars(root)) {
      const tile = participantTile(avatar);
      if (isSpeaking(tile)) return speakerFromTile(tile, handleFromAvatar(avatar));
    }
    return null;
  }
  function detectLikelySpeaker(root = document) {
    const speaking = detectActiveSpeaker(root);
    if (speaking) return speaking;
    const avatars = participantAvatars(root);
    if (avatars.length !== 1) return null;
    return speakerFromTile(participantTile(avatars[0]), handleFromAvatar(avatars[0]));
  }
  function formatSpeaker(speaker) {
    return speaker.name && speaker.name !== speaker.handle ? `${speaker.name} @${speaker.handle}` : `@${speaker.handle}`;
  }
  class SpeakerTimeline {
    constructor(detect = () => detectLikelySpeaker(), now = () => Date.now()) {
      this.detect = detect;
      this.now = now;
    }
    detect;
    now;
    samples = [];
    timer = null;
    start(intervalMs = 500) {
      if (this.timer) return;
      this.sample();
      this.timer = setInterval(() => this.sample(), intervalMs);
    }
    stop() {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    }
    sample() {
      const speaker = this.detect();
      const at = this.now();
      if (speaker) this.samples.push({ at, speaker });
      while (this.samples.length && at - this.samples[0].at > 12e4) this.samples.shift();
    }
    speakerBetween(start, end) {
      const counts = /* @__PURE__ */ new Map();
      for (const sample of this.samples) {
        if (sample.at < start || sample.at > end) continue;
        const entry = counts.get(sample.speaker.handle) ?? { speaker: sample.speaker, count: 0 };
        entry.count += 1;
        counts.set(sample.speaker.handle, entry);
      }
      let best = null;
      for (const entry of counts.values()) {
        if (!best || entry.count > best.count) best = entry;
      }
      return best?.speaker ?? null;
    }
    recentSpeaker(withinMs = 3e3) {
      const end = this.now();
      return this.speakerBetween(end - withinMs, end);
    }
    lastSpeaker() {
      return this.samples.at(-1)?.speaker ?? null;
    }
  }
  function resolveAudioSpeaker(timeline, startedAt, endedAt, detect = () => detectLikelySpeaker()) {
    if (typeof startedAt === "number" && typeof endedAt === "number") {
      const during = timeline.speakerBetween(startedAt, endedAt);
      if (during) return during;
    }
    return timeline.recentSpeaker() ?? timeline.lastSpeaker() ?? detect();
  }
  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
  }
  function isInvalidatedContext(error) {
    return /Extension context invalidated/i.test(errorMessage(error));
  }
  function tryExtensionCall(call, onError) {
    try {
      call();
      return true;
    } catch (error) {
      onError(errorMessage(error));
      return false;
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
  async function loadSettings() {
    const local = globalThis.chrome?.storage?.local;
    if (!local?.get) return { ...DEFAULT_SETTINGS };
    const stored = await local.get({ ...DEFAULT_SETTINGS });
    return { ...DEFAULT_SETTINGS, ...stored };
  }
  let active = true;
  let onSpacePage = false;
  let audioMode = false;
  let audioPaused = false;
  let streamRequested = false;
  let captionPort = null;
  let inputMode = DEFAULT_SETTINGS.inputMode;
  let applyStoredMode = true;
  const speakerTimeline = new SpeakerTimeline();
  function syncSpeakerTimeline() {
    if (onSpacePage || audioMode) speakerTimeline.start();
    else speakerTimeline.stop();
  }
  function shouldObserveCaptions() {
    return shouldObserveCaptionsForState({
      active,
      audioMode,
      inputMode,
      onSpacePage
    });
  }
  function requestSpaceAuth() {
    window.postMessage({
      source: CHAT_AUTH_MESSAGE_SOURCE,
      type: CHAT_AUTH_REQUEST_TYPE,
      spaceId: spaceIdFromDocument(document, location.href)
    }, "*");
  }
  function syncCaptionPort(want) {
    if (want && !captionPort) {
      tryExtensionCall(
        () => {
          captionPort = chrome.runtime.connect({ name: "caption-stream" });
          captionPort.onDisconnect.addListener(() => {
            captionPort = null;
          });
        },
        () => void 0
      );
    }
    if (!want && captionPort) {
      captionPort.disconnect();
      captionPort = null;
    }
  }
  function syncCaptionStream() {
    const want = shouldObserveCaptions();
    syncCaptionPort(want);
    if (want) requestSpaceAuth();
    if (want === streamRequested) return;
    streamRequested = want;
    sendRuntimeRequest({ type: want ? "START_CAPTION_STREAM" : "STOP_CAPTION_STREAM" });
  }
  document.querySelector("#x-spaces-translator-root")?.remove();
  function sendRuntimeRequest(request) {
    void sendUntilConnected(
      () => chrome.runtime.sendMessage(request)
    ).then((response) => {
      if (request.type === "START_CAPTION_STREAM" && response?.ok === false && response.error) {
        overlay.setStatus(response.error);
      }
    }).catch(() => void 0);
  }
  function statusForState() {
    if (audioMode) return audioPaused || !active ? "音频已暂停" : "音频识别中";
    if (inputMode === "audio") return "音频转文字模式：点击扩展图标开始识别";
    return active ? "正在监听字幕数据流" : "已暂停";
  }
  const overlay = new TranslationOverlay({
    onToggle(nextActive) {
      active = nextActive;
      if (audioMode) {
        const request = {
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
        const request = { type: "STOP_AUDIO_CAPTURE" };
        tryExtensionCall(
          () => {
            sendRuntimeRequest(request);
          },
          () => void 0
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
        const request = { type: "STOP_AUDIO_CAPTURE" };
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
  function notifyExtensionInvalidated(pendingId) {
    active = false;
    streamRequested = false;
    sendRuntimeRequest({ type: "STOP_CAPTION_STREAM" });
    speakerTimeline.stop();
    overlay.setStatus("扩展已更新，请刷新 X 页面");
  }
  function persistInputMode(nextMode) {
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
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
      const id2 = crypto.randomUUID();
      overlay.addPending(id2, message.source || "字幕", message.speaker, message.clock);
      if (message.type === "CAPTION_TRANSLATION") {
        overlay.resolve(id2, message.translation);
        overlay.setStatus("字幕数据流已连接");
      } else {
        overlay.resolve(id2, message.error, true);
        overlay.setStatus("翻译失败，请检查设置");
      }
      return false;
    }
    if (message.type !== "AUDIO_TRANSLATION" && message.type !== "AUDIO_TRANSLATION_ERROR") return false;
    if (!active || audioPaused) return false;
    const id = crypto.randomUUID();
    if (message.type === "AUDIO_TRANSLATION_ERROR" && !message.source) overlay.reopen();
    else overlay.setVisible(true);
    const speaker = message.type === "AUDIO_TRANSLATION" ? resolveAudioSpeaker(speakerTimeline, message.startedAt, message.endedAt) : null;
    overlay.addPending(
      id,
      message.source || "音频识别",
      speaker ? formatSpeaker(speaker) : void 0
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
  function syncRoute() {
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
  }, 4e3);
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
})();
