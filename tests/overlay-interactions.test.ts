// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranslationOverlay } from "../src/content/overlay";

function createOverlay(): {
  overlay: TranslationOverlay;
  panel: HTMLElement;
  shadow: ShadowRoot;
} {
  const overlay = new TranslationOverlay({
    onToggle: vi.fn(),
    onClear: vi.fn(),
    onModeChange: vi.fn(),
    onClose: vi.fn()
  });
  overlay.mount();
  const internals = overlay as unknown as {
    panel: HTMLElement;
    shadow: ShadowRoot;
  };
  return { overlay, panel: internals.panel, shadow: internals.shadow };
}

function pointerEvent(type: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

afterEach(() => {
  document.documentElement.replaceChildren();
  vi.unstubAllGlobals();
});

describe("translation overlay window controls", () => {
  it("moves freely when the header is dragged", () => {
    const { panel, shadow } = createOverlay();
    const header = shadow.querySelector("header") as HTMLElement;
    Object.defineProperty(header, "setPointerCapture", { value: vi.fn() });
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 100, top: 100, right: 780, bottom: 520, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    Object.defineProperty(panel, "offsetWidth", { value: 680 });
    Object.defineProperty(panel, "offsetHeight", { value: 420 });

    header.dispatchEvent(pointerEvent("pointerdown", 150, 130));
    header.dispatchEvent(pointerEvent("pointermove", 350, 280));

    expect(panel.style.left).toBe("300px");
    expect(panel.style.top).toBe("250px");
    expect(panel.style.transform).toBe("none");
  });

  it("docks the window into a small circle on the right edge", () => {
    const { panel, shadow } = createOverlay();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 80, top: 80, right: 780, bottom: 500, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    const minimize = shadow.querySelector('[data-action="minimize"]') as HTMLButtonElement;
    const fab = shadow.querySelector(".dock-fab") as HTMLButtonElement;

    minimize.click();

    expect(panel.hidden).toBe(true);
    expect(fab.hidden).toBe(false);
    expect(fab.classList.contains("dock-fab")).toBe(true);
    expect(fab.style.right).toBe("16px");
    expect(fab.style.left).toBe("");
    expect(Number.parseFloat(fab.style.top)).toBeGreaterThanOrEqual(0);
  });

  it("restores the previous window geometry when the docked circle is clicked", () => {
    const { panel, shadow } = createOverlay();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 80, top: 80, right: 780, bottom: 500, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    const minimize = shadow.querySelector('[data-action="minimize"]') as HTMLButtonElement;
    const fab = shadow.querySelector(".dock-fab") as HTMLButtonElement;

    minimize.click();
    fab.click();

    expect(panel.hidden).toBe(false);
    expect(fab.hidden).toBe(true);
    expect(panel.style.left).toBe("100px");
    expect(panel.style.top).toBe("80px");
    expect(panel.style.width).toBe("680px");
    expect(panel.style.height).toBe("420px");
  });

  it("lets the docked circle be dragged vertically while staying on the right", () => {
    const { panel, shadow } = createOverlay();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 80, top: 80, right: 780, bottom: 500, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    const minimize = shadow.querySelector('[data-action="minimize"]') as HTMLButtonElement;
    const fab = shadow.querySelector(".dock-fab") as HTMLButtonElement;
    Object.defineProperty(fab, "setPointerCapture", { value: vi.fn() });
    Object.defineProperty(fab, "offsetHeight", { value: 52 });
    vi.stubGlobal("innerHeight", 800);
    vi.spyOn(fab, "getBoundingClientRect").mockReturnValue({
      x: 1212, y: 184, top: 184, right: 1264, bottom: 236, left: 1212,
      width: 52, height: 52, toJSON: () => ({})
    });

    minimize.click();
    fab.dispatchEvent(pointerEvent("pointerdown", 1260, 200));
    fab.dispatchEvent(pointerEvent("pointermove", 1260, 360));
    fab.dispatchEvent(pointerEvent("pointerup", 1260, 360));

    expect(fab.hidden).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(fab.style.right).toBe("16px");
    expect(fab.style.top).toBe("344px");
  });

  it("marks the docked circle when a new translation arrives", () => {
    const { overlay, panel, shadow } = createOverlay();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 80, top: 80, right: 780, bottom: 500, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    const minimize = shadow.querySelector('[data-action="minimize"]') as HTMLButtonElement;
    const fab = shadow.querySelector(".dock-fab") as HTMLButtonElement;

    minimize.click();
    overlay.addPending("dock-1", "Hello");

    expect(fab.classList.contains("unread")).toBe(true);
    fab.click();
    expect(fab.classList.contains("unread")).toBe(false);
  });

  it("supports maximizing and restoring the previous geometry", () => {
    const { panel, shadow } = createOverlay();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 80, top: 80, right: 780, bottom: 500, left: 100,
      width: 680, height: 420, toJSON: () => ({})
    });
    const maximize = shadow.querySelector('[data-action="maximize"]') as HTMLButtonElement;
    maximize.click();
    expect(panel.style.left).toBe("8px");
    expect(panel.style.right).toBe("8px");
    expect(panel.style.width).toBe("auto");
    maximize.click();
    expect(panel.style.left).toBe("100px");
    expect(panel.style.width).toBe("680px");
    expect(panel.style.height).toBe("420px");
  });

  it("wraps long English source captions instead of clipping them", () => {
    const { shadow } = createOverlay();
    const styles = shadow.querySelector("style")?.textContent ?? "";
    expect(styles).toContain(".source");
    expect(styles).toMatch(/\.source[^}]*white-space:\s*pre-wrap/);
    expect(styles).toMatch(/\.source[^}]*overflow-wrap:\s*anywhere/);
  });

  it("enables free edge resizing in both directions", () => {
    const { shadow } = createOverlay();
    const styles = shadow.querySelector("style")?.textContent ?? "";
    expect(styles).toContain("resize:both");
    expect(styles).toContain("min-width:320px");
    expect(styles).toContain("min-height:150px");
  });

  it("keeps only the latest 30 translation rows", () => {
    const { overlay, shadow } = createOverlay();
    for (let index = 0; index < 35; index += 1) {
      overlay.addPending(String(index), `source ${index}`);
    }
    const rows = [...shadow.querySelectorAll("article")];
    expect(rows).toHaveLength(30);
    expect((rows[0] as HTMLElement).dataset.id).toBe("5");
    expect((rows[29] as HTMLElement).dataset.id).toBe("34");
  });

  it("resolves the matching pending translation without changing other rows", () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const { overlay, shadow } = createOverlay();
    overlay.addPending("first", "Hello", "Alice @alice");
    overlay.addPending("second", "Goodbye");
    overlay.resolve("first", "你好");
    expect(shadow.querySelector('[data-id="first"] .source')?.textContent)
      .toBe("Alice @alice：Hello");
    expect(shadow.querySelector('[data-id="first"] .translation')?.textContent)
      .toBe("Alice @alice：你好");
    expect(shadow.querySelector('[data-id="second"] .translation')?.textContent).toBe("翻译中…");
  });

  it("does not prefix speaker identity onto translation errors", () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const { overlay, shadow } = createOverlay();
    overlay.addPending("audio-1", "Good morning", "Jeffery @jeffery_dev");
    overlay.resolve("audio-1", "语音识别失败", true);
    expect(shadow.querySelector('[data-id="audio-1"] .source')?.textContent)
      .toBe("Jeffery @jeffery_dev：Good morning");
    expect(shadow.querySelector('[data-id="audio-1"] .translation')?.textContent)
      .toBe("语音识别失败");
  });

  it("reports a window close separately from pause", () => {
    const handlers = {
      onToggle: vi.fn(),
      onClear: vi.fn(),
      onModeChange: vi.fn(),
      onClose: vi.fn()
    };
    const overlay = new TranslationOverlay(handlers);
    const shadow = (overlay as unknown as { shadow: ShadowRoot }).shadow;
    (shadow.querySelector('[data-action="close"]') as HTMLButtonElement).click();
    expect(handlers.onClose).toHaveBeenCalledOnce();
    expect(handlers.onToggle).not.toHaveBeenCalled();
  });
});
