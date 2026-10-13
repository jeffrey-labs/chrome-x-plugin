import type { ContentMessage } from "../shared/messages";

const DEV_RELOAD_URL = "ws://127.0.0.1:17373";
const RECONNECT_DELAY_MS = 1_000;

export function startDevReloadClient(): void {
  const manifest = chrome.runtime.getManifest();
  if (!manifest.version_name?.endsWith("-dev")) return;

  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    const socket = new WebSocket(DEV_RELOAD_URL);
    socket.addEventListener("message", (event) => {
      if (event.data !== "reload") return;
      void chrome.tabs.query({
        url: ["https://x.com/*", "https://twitter.com/*"]
      }).then(async (tabs) => {
        await Promise.all(tabs.map((tab) =>
          typeof tab.id === "number"
            ? chrome.tabs.sendMessage(tab.id, {
              type: "DEV_RELOAD_PAGE"
            } satisfies ContentMessage).catch(() => undefined)
            : Promise.resolve()
        ));
        setTimeout(() => chrome.runtime.reload(), 150);
      });
    });
    socket.addEventListener("close", () => {
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
    socket.addEventListener("error", () => socket.close());
  };

  connect();

  chrome.runtime.onSuspend.addListener(() => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
  });
}
