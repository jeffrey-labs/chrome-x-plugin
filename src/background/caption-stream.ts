import {
  accessChatPublic,
  authHandshakeMessage,
  canConnectChat,
  chatnowUrl,
  dedupeCaptions,
  getChatHistory,
  joinRoomMessage,
  parseChatmanCaption,
  type AccessChat,
  type ChatmanCaption,
  type SpaceChatAuth
} from "../shared/chatman";

export interface CaptionStreamState {
  active: boolean;
  waiting?: boolean;
  error?: string;
}

export interface CaptionStreamDeps {
  fetch: typeof fetch;
  WebSocket?: typeof WebSocket;
  onCaption: (caption: ChatmanCaption) => void;
  onState: (state: CaptionStreamState) => void;
  pollDelayMs?: number;
}

const RETRYABLE = /socket hang up|ETIMEDOUT|Failed to fetch|network|HTTP 403/i;

export class CaptionStreamClient {
  private ws: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = true;
  private catchingUp = true;
  private cursor = "";
  private endpoint = "";
  private accessToken = "";
  private historyEndpoint = "";
  private historyToken = "";
  private roomId = "";
  private startedAt = 0;
  private seen = new Set<string>();

  constructor(private readonly deps: CaptionStreamDeps) {}

  isActive(): boolean {
    return !this.closed && Boolean(this.accessToken);
  }

  isOpen(): boolean {
    const open = this.deps.WebSocket?.OPEN ?? 1;
    return this.ws?.readyState === open;
  }

  private hasSocket(): boolean {
    const closed = this.deps.WebSocket?.CLOSED ?? 3;
    return Boolean(this.ws) && this.ws!.readyState !== closed;
  }

  stop(): void {
    const wasActive = this.isActive();
    this.closed = true;
    this.accessToken = "";
    this.cursor = "";
    this.catchingUp = true;
    this.ws?.close();
    this.ws = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (wasActive) this.deps.onState({ active: false });
  }

  async connect(auth: SpaceChatAuth): Promise<void> {
    if (!canConnectChat(auth)) {
      this.deps.onState({ active: false, waiting: true });
      return;
    }
    const access = auth.endpoint && auth.accessToken
      ? {
        endpoint: auth.endpoint,
        access_token: auth.accessToken,
        room_id: auth.spaceId
      }
      : await accessChatPublic(auth.chatToken, this.deps.fetch);
    if (this.closed === false &&
      this.accessToken === access.access_token &&
      this.roomId === (access.room_id || auth.spaceId) &&
      (this.isOpen() || this.timer)
    ) {
      return;
    }
    this.stop();
    this.closed = false;
    this.catchingUp = true;
    this.cursor = "";
    this.seen.clear();
    this.applyAccess(access, auth);
    this.deps.onState({ active: true });
    this.openSocket();
    await this.poll();
  }

  private applyAccess(access: AccessChat, auth: SpaceChatAuth): void {
    this.endpoint = access.endpoint;
    this.accessToken = access.access_token;
    this.roomId = access.room_id || auth.spaceId;
    this.startedAt = auth.startedAt || 0;
    this.historyEndpoint = access.replayEndpoint || access.endpoint;
    this.historyToken = access.replayAccessToken || access.access_token;
  }

  private openSocket(): void {
    const Socket = this.deps.WebSocket;
    if (!Socket || !this.endpoint || !this.accessToken || !this.roomId) return;
    this.ws?.close();
    const socket = new Socket(chatnowUrl(this.endpoint));
    this.ws = socket;
    socket.addEventListener("open", () => {
      if (this.closed || this.ws !== socket) return;
      socket.send(authHandshakeMessage(this.accessToken));
      socket.send(joinRoomMessage(this.roomId));
      this.deps.onState({ active: true });
    });
    socket.addEventListener("message", (event) => {
      if (this.closed || this.ws !== socket) return;
      this.emitCaption(parseChatmanCaption(event.data, this.startedAt));
    });
    socket.addEventListener("close", () => {
      if (this.closed || this.ws !== socket) return;
      this.ws = null;
      this.schedule(1000);
    });
    socket.addEventListener("error", () => {
      if (this.closed || this.ws !== socket) return;
      this.ws = null;
      this.schedule(1000);
    });
  }

  private emitCaption(caption: ChatmanCaption | null): void {
    if (!caption || this.seen.has(caption.id)) return;
    this.seen.add(caption.id);
    this.deps.onCaption(caption);
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.poll();
    }, delayMs);
  }

  private async poll(): Promise<void> {
    if (this.closed) return;
    if (!this.hasSocket()) this.openSocket();
    try {
      const backlog: ChatmanCaption[] = [];
      while (!this.closed) {
        const page = await getChatHistory(
          this.historyEndpoint,
          this.roomId,
          this.historyToken,
          this.cursor,
          this.deps.fetch
        );
        const captions = dedupeCaptions(
          page.messages
            .map((message) => parseChatmanCaption(message, this.startedAt))
            .filter((caption): caption is ChatmanCaption => Boolean(caption))
            .filter((caption) => {
              if (this.seen.has(caption.id)) return false;
              this.seen.add(caption.id);
              return true;
            })
        );
        if (this.catchingUp) backlog.push(...captions);
        else for (const caption of captions) this.deps.onCaption(caption);
        if (this.catchingUp && page.cursor && !page.done) {
          this.cursor = page.cursor;
          continue;
        }
        if (this.catchingUp) {
          for (const caption of backlog.slice(-3)) this.deps.onCaption(caption);
        }
        this.catchingUp = false;
        if (page.cursor) this.cursor = page.cursor;
        this.deps.onState({ active: true });
        this.schedule(page.done ? 2000 : this.deps.pollDelayMs ?? 1500);
        return;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = (error as { status?: number }).status;
      if (status === 503) {
        this.catchingUp = false;
        this.deps.onState({ active: true });
        this.schedule(2000);
        return;
      }
      if (RETRYABLE.test(message) || status === 403 || this.isOpen()) {
        this.schedule(this.isOpen() ? 2000 : 1000);
        return;
      }
      this.deps.onState({ active: false, error: message || "字幕数据流轮询失败" });
      this.schedule(3000);
    }
  }
}
