import {
  emptySpaceChatAuth,
  isCaptionPageMessage,
  isChatAuthPageMessage,
  mergeSpaceChatAuth
} from "../shared/chatman";
import { tryExtensionCall } from "../shared/messages";

declare global {
  interface Window {
    __xspacesTranslatorBridge?: boolean;
  }
}

if (!window.__xspacesTranslatorBridge) {
  window.__xspacesTranslatorBridge = true;
  let lastAuth = emptySpaceChatAuth();

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (isChatAuthPageMessage(event.data)) {
      lastAuth = mergeSpaceChatAuth(lastAuth, event.data);
      tryExtensionCall(
        () => {
          void chrome.runtime.sendMessage({
            type: "SPACE_CHAT_AUTH",
            ...lastAuth
          }).catch(() => undefined);
        },
        () => undefined
      );
      return;
    }
    if (!isCaptionPageMessage(event.data)) return;
    tryExtensionCall(
      () => {
        void chrome.runtime.sendMessage({
          type: "SPACE_CAPTION",
          id: event.data.id,
          text: event.data.text,
          username: event.data.username ?? "",
          displayName: event.data.displayName ?? "",
          timestamp: event.data.timestamp
        }).catch(() => undefined);
      },
      () => undefined
    );
  });
}
