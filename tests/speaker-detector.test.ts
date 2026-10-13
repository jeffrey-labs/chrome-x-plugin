// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { CaptionObserver } from "../src/content/caption-observer";
import {
  detectActiveSpeaker,
  detectLikelySpeaker,
  formatSpeaker,
  resolveAudioSpeaker,
  speakerNearCaption,
  SpeakerTimeline
} from "../src/content/speaker-detector";
import * as speakerDetector from "../src/content/speaker-detector";

const spaceDock = `
  <div id="dock">
    <div class="tile" aria-label="Jeffery is speaking">
      <div data-testid="UserAvatar-Container-jeffery_dev"></div>
      <span>Jeffery</span>
      <span>Speaker</span>
    </div>
    <div class="tile">
      <div data-testid="UserAvatar-Container-bob"></div>
      <span>Bob</span>
      <span>Listener</span>
    </div>
  </div>
  <div data-testid="HoverCard">
    <div aria-label="speaking">
      <div data-testid="UserAvatar-Container-carol"></div>
      <span>Carol</span>
      <div data-testid="UserDescription">Founder, investor and long biography text</div>
    </div>
  </div>`;

describe("speaker detection", () => {
  it("reuses the recent timeline speaker before performing another full scan", () => {
    const resolveCaptionSpeaker = (
      speakerDetector as typeof speakerDetector & {
        resolveCaptionSpeaker?: (
          caption: Element | null,
          recent: { name: string; handle: string } | null,
          detect: () => { name: string; handle: string } | null
        ) => { name: string; handle: string } | null;
      }
    ).resolveCaptionSpeaker;
    document.body.innerHTML = '<span id="caption">Hello</span>';
    const detect = vi.fn(() => ({ name: "Slow", handle: "scan" }));
    expect(resolveCaptionSpeaker?.(
      document.querySelector("#caption"),
      { name: "Alice", handle: "alice" },
      detect
    )).toEqual({ name: "Alice", handle: "alice" });
    expect(detect).not.toHaveBeenCalled();
  });

  it("returns nickname and handle of the speaking participant without bio", () => {
    document.body.innerHTML = spaceDock;
    const speaker = detectActiveSpeaker();
    expect(speaker).toEqual({ name: "Jeffery", handle: "jeffery_dev" });
    expect(formatSpeaker(speaker!)).toBe("Jeffery @jeffery_dev");
  });

  it("uses the only visible participant when nobody is marked as speaking", () => {
    document.body.innerHTML = `
      <div id="dock">
        <div class="tile">
          <div data-testid="UserAvatar-Container-solo_user"></div>
          <span>Solo</span>
        </div>
      </div>`;
    expect(detectActiveSpeaker()).toBeNull();
    expect(detectLikelySpeaker()).toEqual({ name: "Solo", handle: "solo_user" });
  });

  it("ignores avatars inside profile hover cards", () => {
    document.body.innerHTML = `
      <div data-testid="HoverCard">
        <div aria-label="speaking">
          <div data-testid="UserAvatar-Container-carol"></div>
          <span>Carol</span>
        </div>
      </div>`;
    expect(detectActiveSpeaker()).toBeNull();
  });

  it("does not treat short caption text as the speaker nickname", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <div data-testid="UserAvatar-Container-alice"></div>
        <span>Alice</span>
        <span id="caption" dir="auto">Hello</span>
      </div>`;
    expect(speakerNearCaption(document.querySelector("#caption"))).toEqual({
      name: "Alice",
      handle: "alice"
    });
  });

  it("uses the avatar placed next to a caption", () => {
    document.body.innerHTML = `
      <div data-testid="captionContainer">
        <div data-testid="UserAvatar-Container-alice"></div>
        <span>Alice</span>
        <span id="caption" data-testid="captionText">Hello everyone</span>
      </div>`;
    const caption = document.querySelector("#caption");
    expect(speakerNearCaption(caption)).toEqual({ name: "Alice", handle: "alice" });
  });

  it("removes the speaker name and handle before translating the speech", () => {
    const stripSpeakerLabel = (
      speakerDetector as typeof speakerDetector & {
        stripSpeakerLabel?: (
          text: string,
          speaker: { name: string; handle: string }
        ) => string;
      }
    ).stripSpeakerLabel;
    expect(stripSpeakerLabel?.(
      "Jeffery Chen @jeffery_dev Hello everyone",
      { name: "Jeffery Chen", handle: "jeffery_dev" }
    )).toBe("Hello everyone");
  });

  it("picks the most frequent speaker within an audio segment window", () => {
    let now = 0;
    const sequence = [
      { name: "Alice", handle: "alice" },
      { name: "Bob", handle: "bob" },
      { name: "Bob", handle: "bob" },
      null
    ];
    let index = 0;
    const timeline = new SpeakerTimeline(() => sequence[index++] ?? null, () => now);
    for (let step = 0; step < sequence.length; step += 1) {
      now = 1000 + step * 500;
      timeline.sample();
    }
    expect(timeline.speakerBetween(1000, 2500)).toEqual({ name: "Bob", handle: "bob" });
    expect(timeline.speakerBetween(5000, 6000)).toBeNull();
  });

  it("samples immediately when the speaker timeline starts", () => {
    const detect = vi.fn(() => ({ name: "Jeffery", handle: "jeffery_dev" }));
    const timeline = new SpeakerTimeline(detect, () => 1000);
    timeline.start(60_000);
    expect(detect).toHaveBeenCalledOnce();
    expect(timeline.speakerBetween(1000, 1000)).toEqual({ name: "Jeffery", handle: "jeffery_dev" });
    timeline.stop();
  });

  it("falls back to the latest speaker when an audio window has no samples", () => {
    let now = 1000;
    const timeline = new SpeakerTimeline(
      () => ({ name: "Jeffery", handle: "jeffery_dev" }),
      () => now
    );
    timeline.sample();
    now = 8000;
    expect(timeline.speakerBetween(7000, 8000)).toBeNull();
    expect(resolveAudioSpeaker(timeline, 7000, 8000)).toEqual({
      name: "Jeffery",
      handle: "jeffery_dev"
    });
  });

  it("uses a live detect fallback when the timeline is empty", () => {
    const timeline = new SpeakerTimeline(() => null, () => 1000);
    expect(resolveAudioSpeaker(
      timeline,
      1,
      2,
      () => ({ name: "Live", handle: "live_user" })
    )).toEqual({ name: "Live", handle: "live_user" });
  });
});

describe("profile bio filtering", () => {
  it("does not treat hover card bio updates as captions", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div data-testid="HoverCard">
        <div id="bio" data-testid="UserDescription" dir="auto">Original biography text for this user</div>
      </div>`;
    const bio = document.querySelector("#bio") as HTMLElement;
    vi.spyOn(bio, "getBoundingClientRect").mockReturnValue({
      x: 100, y: 400, top: 400, right: 500, bottom: 450, left: 100,
      width: 400, height: 50, toJSON: () => ({})
    });
    const received: string[] = [];
    const observer = new CaptionObserver((text) => received.push(text));
    observer.start();
    await vi.runAllTimersAsync();
    bio.firstChild!.textContent = "Updated biography text that should never be translated";
    await Promise.resolve();
    await vi.runAllTimersAsync();
    expect(received).toEqual([]);
    observer.stop();
    vi.useRealTimers();
  });
});
