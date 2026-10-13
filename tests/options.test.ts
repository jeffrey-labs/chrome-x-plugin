// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/settings";

let storageSet: ReturnType<typeof vi.fn>;
let sendMessage: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = `
    <form>
      <input type="radio" name="inputMode" value="captions" checked>
      <input type="radio" name="inputMode" value="audio">
      <select id="provider"><option value="google">Google</option><option value="openai">OpenAI</option></select>
      <section id="openaiSettings"></section>
      <section id="sttSettings"></section>
      <input id="apiBaseUrl"><input id="apiKey"><input id="model">
      <input id="targetLanguage"><input id="sttApiKey"><input id="sttModel">
      <input id="audioChunkSeconds">
      <button id="test" type="button"></button>
      <button id="testStt" type="button"></button>
      <button type="submit"></button>
      <output id="status"></output>
    </form>`;
  storageSet = vi.fn(async () => undefined);
  sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: vi.fn(async () => ({ ...DEFAULT_SETTINGS })),
        set: storageSet
      }
    },
    permissions: {
      request: vi.fn(async () => true)
    },
    runtime: {
      sendMessage
    }
  });
  await import("../src/options/index");
  await vi.waitFor(() => {
    expect((document.querySelector("#targetLanguage") as HTMLInputElement).value).toBe("zh-CN");
  });
});

describe("options page", () => {
  it("switches to audio mode and saves validated STT settings", async () => {
    const audio = document.querySelector(
      'input[name="inputMode"][value="audio"]'
    ) as HTMLInputElement;
    audio.checked = true;
    audio.dispatchEvent(new Event("change"));
    expect(document.querySelector("#sttSettings")?.classList.contains("hidden")).toBe(false);

    (document.querySelector("#sttApiKey") as HTMLInputElement).value = "gsk_test";
    (document.querySelector("#audioChunkSeconds") as HTMLInputElement).value = "8";
    document.querySelector("form")?.dispatchEvent(new Event("submit", {
      bubbles: true,
      cancelable: true
    }));

    await vi.waitFor(() => {
      expect(storageSet).toHaveBeenCalledWith(expect.objectContaining({
        inputMode: "audio",
        sttApiKey: "gsk_test",
        audioChunkSeconds: 8
      }));
    });
  });

  it("stops audio capture when captions mode is saved", async () => {
    document.querySelector("form")?.dispatchEvent(new Event("submit", {
      bubbles: true,
      cancelable: true
    }));
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({ type: "STOP_AUDIO_CAPTURE" });
    });
    expect((document.querySelector("#status") as HTMLOutputElement).textContent)
      .toBe("设置已保存");
  });
});
