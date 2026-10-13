import { describe, expect, it } from "vitest";
import * as modeSwitch from "../src/content/overlay";

type Transition = {
  inputMode: "captions" | "audio";
  observeCaptions: boolean;
  stopAudio: boolean;
  status: string;
};

const transition = (
  modeSwitch as typeof modeSwitch & {
    planModeTransition?: (
      nextMode: "captions" | "audio",
      audioActive: boolean
    ) => Transition;
  }
).planModeTransition;
const formatSourceLine = (
  modeSwitch as typeof modeSwitch & {
    formatSourceLine?: (source: string, speaker?: string) => string;
  }
).formatSourceLine;
const shouldObserveCaptionsForState = (
  modeSwitch as typeof modeSwitch & {
    shouldObserveCaptionsForState?: (state: {
      active: boolean;
      audioMode: boolean;
      inputMode: "captions" | "audio";
      onSpacePage: boolean;
    }) => boolean;
  }
).shouldObserveCaptionsForState;

describe("overlay input mode switch", () => {
  it("observes captions only while active on a Space page", () => {
    expect(shouldObserveCaptionsForState?.({
      active: true,
      audioMode: false,
      inputMode: "captions",
      onSpacePage: true
    })).toBe(true);
    expect(shouldObserveCaptionsForState?.({
      active: true,
      audioMode: false,
      inputMode: "captions",
      onSpacePage: false
    })).toBe(false);
  });

  it("stops audio and resumes caption observation when captions are selected", () => {
    expect(transition?.("captions", true)).toEqual({
      inputMode: "captions",
      observeCaptions: true,
      stopAudio: true,
      status: "正在监听字幕数据流"
    });
  });

  it("stops caption observation and prompts for an extension click in audio mode", () => {
    expect(transition?.("audio", false)).toEqual({
      inputMode: "audio",
      observeCaptions: false,
      stopAudio: false,
      status: "音频模式已选择，请点击浏览器工具栏扩展图标开始"
    });
  });
});

describe("overlay source formatting", () => {
  it("prefixes extracted speech with the original speaker identity", () => {
    expect(formatSourceLine?.("Hello everyone", "Alice @alice")).toBe(
      "Alice @alice：Hello everyone"
    );
  });

  it("shows only speech when the speaker cannot be detected", () => {
    expect(formatSourceLine?.("Hello everyone")).toBe("Hello everyone");
  });

  it("prefixes the Space timeline clock used by caption extraction", () => {
    expect(formatSourceLine?.("Hello everyone", "Alice @alice", "00:01:05")).toBe(
      "00:01:05 | Alice @alice：Hello everyone"
    );
  });

  it("prefixes audio speech the same way as caption speech", () => {
    expect(formatSourceLine?.("Good morning", "Jeffery @jeffery_dev")).toBe(
      "Jeffery @jeffery_dev：Good morning"
    );
  });
});
