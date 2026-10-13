// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import * as captionObserver from "../src/content/caption-observer";
import {
  CaptionObserver,
  extractCaptionTexts,
  normalizeCaption,
  parseLiveCaption
} from "../src/content/caption-observer";

const isSpaceContext = (
  captionObserver as typeof captionObserver & {
    isSpaceContext?: (pathname: string, root: ParentNode) => boolean;
  }
).isSpaceContext;

describe("caption extraction", () => {
  it("detects an embedded Space caption surface outside the /i/spaces route", () => {
    document.body.innerHTML = `
      <main>
        <div data-testid="captionContainer">
          <span data-testid="captionText">Embedded live caption</span>
        </div>
      </main>`;
    expect(isSpaceContext?.("/home", document)).toBe(true);
    document.body.innerHTML = "<main>Ordinary timeline</main>";
    expect(isSpaceContext?.("/home", document)).toBe(false);
    expect(isSpaceContext?.("/i/spaces/123", document)).toBe(true);
  });

  it("normalizes whitespace", () => {
    expect(normalizeCaption(" hello \n  world ")).toBe("hello world");
  });

  it("parses English speech out of an X live caption line", () => {
    expect(parseLiveCaption(
      "@ali_da_persian : Ali_DA_Persian 🎤 just making sure I'm on the sideline watching him do"
    )).toEqual({
      handle: "ali_da_persian",
      name: "Ali_DA_Persian",
      speech: "just making sure I'm on the sideline watching him do"
    });
  });

  it("extracts only English speech from stacked X caption lines", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <span data-testid="captionText">@ali_da_persian : Ali_DA_Persian 🎤 just making sure I'm on the sideline watching him do @ali_da_persian : Ali_DA_Persian 🎤 We have Mike Evans like I can't believe it</span>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual([
      "just making sure I'm on the sideline watching him do",
      "We have Mike Evans like I can't believe it"
    ]);
  });

  it("does not treat the host recording notice as spoken captions", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <span data-testid="captionText">The host is recording this Space. Everyone that speaks will be included in the public recording.</span>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual([]);
  });

  it("prefers the inner English caption over a concatenated parent node", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <div data-testid="captionText">
          <span dir="auto">@bob : Bob 🎤 this older caption should not hide the new one</span>
          <span dir="auto">@bob : Bob 🎤 this is the newest English caption line</span>
        </div>
      </div>`;
    expect(extractCaptionTexts(document)).toContain("this is the newest English caption line");
    expect(extractCaptionTexts(document).some((text) =>
      text.includes("this older caption") && text.includes("newest English")
    )).toBe(false);
  });

  it("does not treat a speaker Show captions control as spoken text", () => {
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <div data-testid="captions">
          <div dir="auto">Show captions</div>
        </div>
        <div>
          <div data-testid="UserAvatar-Container-alice"></div>
          <span>Alice</span>
          <div dir="auto">Show captions</div>
        </div>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual([]);
  });

  it("ignores Show captions mutations that are not spoken captions", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <div id="control" dir="auto">Captions off</div>
      </div>`;
    const control = document.querySelector("#control") as HTMLElement;
    vi.spyOn(control, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 400, top: 400, right: 500, bottom: 450, left: 100,
      width: 400, height: 40, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    control.firstChild!.textContent = "Show captions";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received.some((text) => /show captions/i.test(text))).toBe(false);
    observer.stop();
    vi.useRealTimers();
  });

  it("extracts short spoken captions next to a speaker avatar", () => {
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <button data-testid="showCaptions">Hide captions</button>
        <div>
          <div data-testid="UserAvatar-Container-alice"></div>
          <span>Alice</span>
          <div dir="auto">Hello</div>
        </div>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual(["Hello"]);
  });

  it("extracts space live-region captions without caption test ids", () => {
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <div aria-live="polite">We should listen to this caption line now</div>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual([
      "We should listen to this caption line now"
    ]);
  });

  it("extracts spoken captions even when a Show captions control and speaker avatar are present", () => {
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <button data-testid="showCaptions">Hide captions</button>
        <div id="caption-row">
          <div data-testid="UserAvatar-Container-alice"></div>
          <span>Alice</span>
          <div dir="auto">Thank you everyone for joining tonight</div>
        </div>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual(["Thank you everyone for joining tonight"]);
  });

  it("extracts Japanese spoken captions next to a speaker avatar", () => {
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <button data-testid="showCaptions">Hide captions</button>
        <div>
          <div data-testid="UserAvatar-Container-alice"></div>
          <span>Alice</span>
          <div dir="auto">皆さん、本日はありがとうございます</div>
        </div>
      </div>`;
    expect(extractCaptionTexts(document)).toEqual(["皆さん、本日はありがとうございます"]);
  });

  it("captures live caption mutations on a speaker row that includes an avatar", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <button data-testid="showCaptions">Hide captions</button>
        <div id="caption-row">
          <div data-testid="UserAvatar-Container-alice"></div>
          <span>Alice</span>
          <div id="speech" dir="auto">Waiting for speech</div>
        </div>
      </div>`;
    const row = document.querySelector("#caption-row") as HTMLElement;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({
      x: 80, y: 400, top: 400, right: 520, bottom: 480, left: 80,
      width: 440, height: 80, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    row.querySelector("#speech")!.textContent = "Thank you everyone for joining tonight";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received.some((text) => text.includes("Thank you everyone for joining tonight"))).toBe(true);
    expect(received.some((text) => /hide captions/i.test(text))).toBe(false);
    observer.stop();
    vi.useRealTimers();
  });

  it("prefers X caption test ids and removes duplicates", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <span data-testid="captionText">Hello   world</span>
        <span data-testid="captionText">Hello world</span>
      </div>
      <div aria-live="polite"><span>ordinary page notification</span></div>`;
    expect(extractCaptionTexts(document)).toEqual(["Hello world"]);
  });

  it("debounces mutations and suppresses recent duplicates", async () => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div data-testid="captionContainer"><span data-testid="captionText">First line</span></div>';
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    document.querySelector('[data-testid="captionText"]')!.textContent = "First line";
    await vi.runAllTimersAsync();
    expect(received).toEqual(["First line"]);
    observer.stop();
    vi.useRealTimers();
  });

  it("captures visible live text mutations when X exposes no caption test id", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<main><div id="live" dir="auto">Waiting for live caption</div></main>';
    const live = document.querySelector("#live") as HTMLElement;
    vi.spyOn(live, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 400, top: 400, right: 500, bottom: 450, left: 100,
      width: 400, height: 50, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    live.firstChild!.textContent = "This is a newly updated live caption sentence";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received).toContain("This is a newly updated live caption sentence");
    observer.stop();
    vi.useRealTimers();
  });

  it("does not translate participant identity cards as captions", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <div id="participant">
          <div data-testid="UserAvatar-Container-jeffery_dev"></div>
          <span>Jeffery</span><span>@jeffery_dev</span><span>Speaker</span>
        </div>
      </div>`;
    const participant = document.querySelector("#participant") as HTMLElement;
    vi.spyOn(participant, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 400, top: 400, right: 500, bottom: 450, left: 100,
      width: 400, height: 50, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    participant.querySelector("span")!.textContent = "Jeffery Chen";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received).toEqual([]);
    observer.stop();
    vi.useRealTimers();
  });

  it("captures short speech inside an X Space when no caption test id exists", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-testid="sheetDialog">
        <div id="caption" dir="auto">Waiting for speech</div>
      </div>`;
    const caption = document.querySelector("#caption") as HTMLElement;
    vi.spyOn(caption, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 400, top: 400, right: 500, bottom: 450, left: 100,
      width: 400, height: 50, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    caption.firstChild!.textContent = "Thank you";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received).toContain("Thank you");
    observer.stop();
    vi.useRealTimers();
  });

  it("does not repeat full-document selector scans for rapid unrelated mutations", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<main><span id="counter">0</span></main>';
    const observer = new CaptionObserver(() => undefined);
    observer.start();
    await vi.runAllTimersAsync();

    const queryAll = vi.spyOn(document, "querySelectorAll");
    const counter = document.querySelector("#counter")!;
    queryAll.mockClear();
    for (let value = 1; value <= 3; value += 1) {
      counter.textContent = String(value);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(500);
    }

    expect(queryAll).not.toHaveBeenCalled();
    observer.stop();
    vi.useRealTimers();
  });
});
