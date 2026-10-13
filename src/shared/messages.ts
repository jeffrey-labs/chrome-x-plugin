export interface CaptionSegment {
  id: string;
  text: string;
  capturedAt: number;
}

export type RuntimeRequest =
  | { type: "TRANSLATE"; segment: CaptionSegment }
  | { type: "TEST_CONNECTION" }
  | { type: "START_AUDIO_CAPTURE"; tabId: number }
  | { type: "STOP_AUDIO_CAPTURE" }
  | { type: "PAUSE_AUDIO_CAPTURE" }
  | { type: "RESUME_AUDIO_CAPTURE" }
  | { type: "START_CAPTION_STREAM" }
  | { type: "STOP_CAPTION_STREAM" }
  | {
    type: "SPACE_CHAT_AUTH";
    spaceId: string;
    mediaKey: string;
    chatToken: string;
    endpoint: string;
    accessToken: string;
    startedAt?: number;
  }
  | {
    type: "SPACE_CAPTION";
    id: string;
    text: string;
    username: string;
    displayName: string;
    timestamp: number;
  }
  | {
    type: "OFFSCREEN_STATUS";
    active: boolean;
    paused: boolean;
    tabId: number | null;
    error: string;
  }
  | { type: "STT_TRANSCRIPT"; text: string; tabId: number; startedAt?: number; endedAt?: number }
  | { type: "STT_ERROR"; error: string; tabId: number };

export type ContentMessage =
  | {
    type: "AUDIO_TRANSLATION";
    source: string;
    translation: string;
    startedAt?: number;
    endedAt?: number;
  }
  | { type: "AUDIO_TRANSLATION_ERROR"; source: string; error: string }
  | { type: "AUDIO_CAPTURE_STATE"; active: boolean; paused?: boolean }
  | {
    type: "CAPTION_TRANSLATION";
    source: string;
    translation: string;
    speaker?: string;
    clock?: string;
  }
  | {
    type: "CAPTION_TRANSLATION_ERROR";
    source: string;
    error: string;
    speaker?: string;
    clock?: string;
  }
  | {
    type: "CAPTION_STREAM_STATE";
    active: boolean;
    waiting?: boolean;
    error?: string;
  }
  | { type: "SHOW_OVERLAY" }
  | { type: "PING_TRANSLATOR" }
  | { type: "DEV_RELOAD_PAGE" };

export type RuntimeResponse =
  | { ok: true; translation?: string }
  | { ok: false; error: string };

export class SerialTaskQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isInvalidatedContext(error: unknown): boolean {
  return /Extension context invalidated/i.test(errorMessage(error));
}

export function tryExtensionCall(
  call: () => void,
  onError: (message: string) => void
): boolean {
  try {
    call();
    return true;
  } catch (error) {
    onError(errorMessage(error));
    return false;
  }
}

export function isDevReloadMessage(value: unknown): value is { type: "DEV_RELOAD_PAGE" } {
  return Boolean(value && typeof value === "object" &&
    "type" in value && value.type === "DEV_RELOAD_PAGE");
}

export function canQueueAudioChunk(pending: number, limit = 3): boolean {
  return pending < limit;
}

export function isMissingReceiverError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /Could not establish connection|Receiving end does not exist/i.test(text);
}

export async function sendUntilConnected<T>(
  send: () => Promise<T>,
  attempts = 20,
  delayMs = 50
): Promise<T> {
  let lastError: unknown;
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
  throw lastError instanceof Error
    ? lastError
    : new Error("Could not establish connection. Receiving end does not exist.");
}

export function isRuntimeRequest(value: unknown): value is RuntimeRequest {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const request = value as Record<string, unknown>;
  if (request.type === "TEST_CONNECTION") return true;
  if (request.type === "STOP_AUDIO_CAPTURE") return true;
  if (request.type === "PAUSE_AUDIO_CAPTURE") return true;
  if (request.type === "RESUME_AUDIO_CAPTURE") return true;
  if (request.type === "START_CAPTION_STREAM") return true;
  if (request.type === "STOP_CAPTION_STREAM") return true;
  if (request.type === "SPACE_CHAT_AUTH") {
    return typeof request.spaceId === "string" &&
      typeof request.mediaKey === "string" &&
      typeof request.chatToken === "string" &&
      typeof request.endpoint === "string" &&
      typeof request.accessToken === "string";
  }
  if (request.type === "SPACE_CAPTION") {
    return typeof request.id === "string" &&
      typeof request.text === "string" &&
      typeof request.username === "string" &&
      typeof request.displayName === "string";
  }
  if (request.type === "OFFSCREEN_STATUS") {
    return typeof request.active === "boolean" &&
      typeof request.paused === "boolean" &&
      (typeof request.tabId === "number" || request.tabId === null) &&
      typeof request.error === "string";
  }
  if (request.type === "START_AUDIO_CAPTURE") {
    return typeof request.tabId === "number";
  }
  if (request.type === "STT_TRANSCRIPT") {
    return typeof request.text === "string" && typeof request.tabId === "number";
  }
  if (request.type === "STT_ERROR") {
    return typeof request.error === "string" && typeof request.tabId === "number";
  }
  if (request.type !== "TRANSLATE" || !request.segment || typeof request.segment !== "object") {
    return false;
  }
  const segment = request.segment as Record<string, unknown>;
  return typeof segment.id === "string" && typeof segment.text === "string";
}
