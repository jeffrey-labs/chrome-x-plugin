import type { InputMode } from "../shared/settings";

export interface OverlayHandlers {
  onToggle(active: boolean): void;
  onClear(): void;
  onModeChange(mode: InputMode): void;
  onClose(): void;
}

export interface ModeTransition {
  inputMode: InputMode;
  observeCaptions: boolean;
  stopAudio: boolean;
  status: string;
}

export function shouldObserveCaptionsForState(state: {
  active: boolean;
  audioMode: boolean;
  inputMode: InputMode;
  onSpacePage: boolean;
}): boolean {
  return state.active &&
    !state.audioMode &&
    state.inputMode === "captions" &&
    state.onSpacePage;
}

export function planModeTransition(
  nextMode: InputMode,
  audioActive: boolean
): ModeTransition {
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

export function formatSourceLine(source: string, speaker?: string, clock?: string): string {
  const line = speaker ? `${speaker}：${source}` : source;
  return clock ? `${clock} | ${line}` : line;
}

export class TranslationOverlay {
  private readonly host = document.createElement("div");
  private readonly shadow = this.host.attachShadow({ mode: "closed" });
  private readonly list: HTMLElement;
  private readonly status: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly dockFab: HTMLButtonElement;
  private active = true;
  private sourceFontSize = 12;
  private translationFontSize = 14;
  private savedGeometry: Partial<CSSStyleDeclaration> | null = null;
  private dockRestoreGeometry: Partial<CSSStyleDeclaration> | null = null;
  private docked = false;
  private fabMoved = false;
  private dismissed = false;

  constructor(handlers: OverlayHandlers) {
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

    this.panel = this.shadow.querySelector(".panel") as HTMLElement;
    this.dockFab = this.shadow.querySelector(".dock-fab") as HTMLButtonElement;
    this.list = this.shadow.querySelector(".list") as HTMLElement;
    this.status = this.shadow.querySelector("footer") as HTMLElement;
    this.toggle = this.shadow.querySelector('[data-action="toggle"]') as HTMLButtonElement;
    this.toggle.addEventListener("click", () => {
      this.setRunning(!this.active, true);
      handlers.onToggle(this.active);
    });
    this.shadow.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        const mode: InputMode = button.dataset.mode === "audio" ? "audio" : "captions";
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
    this.shadow.querySelectorAll<HTMLButtonElement>("[data-font]").forEach((button) => {
      button.addEventListener("click", () => this.adjustFont(button.dataset.font ?? ""));
    });
    this.setupDragging();
    this.setupFabDragging();
    window.addEventListener("resize", () => this.keepInViewport());
  }

  private adjustFont(action: string): void {
    if (action.startsWith("source")) {
      this.sourceFontSize = Math.min(32, Math.max(9,
        this.sourceFontSize + (action.endsWith("up") ? 1 : -1)));
      this.panel.style.setProperty("--source-size", `${this.sourceFontSize}px`);
    } else {
      this.translationFontSize = Math.min(40, Math.max(10,
        this.translationFontSize + (action.endsWith("up") ? 1 : -1)));
      this.panel.style.setProperty("--translation-size", `${this.translationFontSize}px`);
    }
  }

  private setupDragging(): void {
    const header = this.shadow.querySelector("header") as HTMLElement;
    header.addEventListener("pointerdown", (event) => {
      if ((event.target as Element).closest("button") || this.savedGeometry) return;
      const rect = this.panel.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      header.setPointerCapture(event.pointerId);

      const move = (moveEvent: PointerEvent) => {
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

  private toggleMaximize(): void {
    const button = this.shadow.querySelector('[data-action="maximize"]') as HTMLButtonElement;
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

  private snapshotGeometry(element: HTMLElement): Partial<CSSStyleDeclaration> {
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

  private dockToRight(): void {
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

  private undock(): void {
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

  private setupFabDragging(): void {
    this.dockFab.addEventListener("pointerdown", (event) => {
      const rect = this.dockFab.getBoundingClientRect();
      const offsetY = event.clientY - rect.top;
      const startY = event.clientY;
      this.fabMoved = false;
      this.dockFab.setPointerCapture(event.pointerId);

      const move = (moveEvent: PointerEvent) => {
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

  private keepInViewport(): void {
    if (this.host.style.display === "none") return;
    if (this.docked) {
      const rect = this.dockFab.getBoundingClientRect();
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - rect.height - 8));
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
    if (rect.right <= window.innerWidth && rect.bottom <= window.innerHeight &&
      rect.left >= 0 && rect.top >= 0) return;
    Object.assign(this.panel.style, {
      left: `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`,
      top: `${Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))}px`,
      transform: "none"
    });
  }

  mount(): void {
    document.documentElement.append(this.host);
  }

  isActive(): boolean {
    return this.active;
  }

  setRunning(running: boolean, updateStatus = true): void {
    this.active = running;
    this.toggle.textContent = running ? "暂停" : "开始";
    if (updateStatus) this.setStatus(running ? "正在监听" : "已暂停");
  }

  setInputMode(mode: InputMode): void {
    this.shadow.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => {
      button.classList.toggle("active", button.dataset.mode === mode);
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    });
    this.host.dataset.inputMode = mode;
  }

  setVisible(visible: boolean): void {
    if (visible && this.dismissed) return;
    this.host.style.display = visible ? "" : "none";
  }

  reopen(): void {
    this.dismissed = false;
    this.host.style.display = "";
    if (this.docked) this.undock();
  }

  addPending(id: string, source: string, speaker?: string, clock?: string): void {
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

  resolve(id: string, text: string, error = false): void {
    const row = this.list.querySelector(`[data-id="${CSS.escape(id)}"]`);
    const target = row?.querySelector(".translation");
    if (!target || !(row instanceof HTMLElement)) return;
    const speaker = error ? undefined : row.dataset.speaker;
    target.textContent = formatSourceLine(text, speaker);
    target.classList.toggle("error", error);
  }

  setStatus(text: string): void {
    this.status.textContent = text;
  }

  clear(): void {
    this.list.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "等待 X Spaces 字幕…";
    this.list.append(empty);
  }
}
