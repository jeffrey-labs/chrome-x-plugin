(function() {
  "use strict";
  const CHAT_AUTH_MESSAGE_SOURCE = "x-spaces-translator";
  const CHAT_AUTH_MESSAGE_TYPE = "SPACE_CHAT_AUTH";
  const CHAT_CAPTION_MESSAGE_TYPE = "SPACE_CAPTION";
  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }
  function emptySpaceChatAuth() {
    return {
      spaceId: "",
      mediaKey: "",
      chatToken: "",
      endpoint: "",
      accessToken: "",
      startedAt: 0
    };
  }
  function mergeSpaceChatAuth(current, incoming) {
    return {
      spaceId: incoming.spaceId?.trim() || current.spaceId,
      mediaKey: incoming.mediaKey?.trim() || current.mediaKey,
      chatToken: incoming.chatToken?.trim() || current.chatToken,
      endpoint: incoming.endpoint?.trim() || current.endpoint,
      accessToken: incoming.accessToken?.trim() || current.accessToken,
      startedAt: incoming.startedAt && incoming.startedAt > 0 ? incoming.startedAt : current.startedAt
    };
  }
  function hasChatAuthProgress(auth) {
    return Boolean(
      auth.spaceId || auth.mediaKey || auth.chatToken || auth.endpoint && auth.accessToken
    );
  }
  function isChatAuthPageMessage(value) {
    const record = asRecord(value);
    return Boolean(
      record && record.source === CHAT_AUTH_MESSAGE_SOURCE && record.type === CHAT_AUTH_MESSAGE_TYPE && hasChatAuthProgress(record)
    );
  }
  function isCaptionPageMessage(value) {
    const record = asRecord(value);
    return Boolean(
      record && record.source === CHAT_AUTH_MESSAGE_SOURCE && record.type === CHAT_CAPTION_MESSAGE_TYPE && typeof record.text === "string" && record.text.trim()
    );
  }
  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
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
            }).catch(() => void 0);
          },
          () => void 0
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
          }).catch(() => void 0);
        },
        () => void 0
      );
    });
  }
})();
