import {
  type ClientMessage,
  PING_TEXT,
  PROTOCOL_VERSION,
  type ServerMessage,
  SIGNAL_PATH,
  serverMessageSchema,
  TwocanError,
} from "@twocan/protocol";

type Outgoing = ClientMessage extends infer M
  ? M extends { v: number }
    ? Omit<M, "v">
    : never
  : never;

/** How often keepalives go out. Chrome may stretch timers in background tabs; that is fine here. */
const KEEPALIVE_MS = 25_000;
const CONNECT_TIMEOUT_MS = 10_000;

export function signalBaseUrl(): string {
  const configured = import.meta.env.VITE_SIGNAL_URL as string | undefined;
  if (configured) return configured.replace(/^http/, "ws");
  return "ws://localhost:8787";
}

/**
 * One WebSocket to the signal server (docs/ARCHITECTURE.md §6). Server messages are validated
 * before anyone sees them; anything invalid closes the socket.
 */
export class SignalClient {
  private handlers = new Set<(m: ServerMessage) => void>();
  private closeHandlers = new Set<(info: { code: number; reason: string }) => void>();
  private keepalive?: ReturnType<typeof setInterval>;
  private backlog: ServerMessage[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => this.onMessage(e));
    ws.addEventListener("close", (e) => this.handleClose(e.code, e.reason));
    this.keepalive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(PING_TEXT);
    }, KEEPALIVE_MS);
  }

  /** Opens a socket for `query` (`""`, `?room=…` or `?code=…`). */
  static connect(query: string, base = signalBaseUrl()): Promise<SignalClient> {
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${base}${SIGNAL_PATH}${query}`);
      } catch (cause) {
        reject(new TwocanError("E_SIGNAL_UNREACHABLE", "bad signal URL", { cause }));
        return;
      }
      const timer = setTimeout(() => {
        ws.close();
        reject(new TwocanError("E_SIGNAL_UNREACHABLE", "signal connect timed out"));
      }, CONNECT_TIMEOUT_MS);
      const client = new SignalClient(ws);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(client);
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          client.dispose();
          reject(new TwocanError("E_SIGNAL_UNREACHABLE", "cannot reach the signal server"));
        },
        { once: true },
      );
    });
  }

  send(message: Outgoing): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ ...message, v: PROTOCOL_VERSION }));
  }

  /** Subscribes to server messages; messages that arrived earlier are replayed once. */
  on(handler: (m: ServerMessage) => void): () => void {
    this.handlers.add(handler);
    for (const m of this.backlog.splice(0)) handler(m);
    return () => this.handlers.delete(handler);
  }

  onClose(handler: (info: { code: number; reason: string }) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  /** Resolves with the first message matching `pick`, or rejects on an error message or close. */
  waitFor<T extends ServerMessage["t"]>(...types: T[]): Promise<Extract<ServerMessage, { t: T }>> {
    return new Promise((resolve, reject) => {
      const offClose = this.onClose(() => {
        off();
        reject(new TwocanError("E_SIGNAL_LOST", "signal connection closed"));
      });
      const off = this.on((m) => {
        if ((types as string[]).includes(m.t)) {
          off();
          offClose();
          resolve(m as Extract<ServerMessage, { t: T }>);
        } else if (m.t === "error") {
          off();
          offClose();
          reject(new TwocanError(m.code));
        }
      });
    });
  }

  close(): void {
    this.dispose();
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
      this.ws.close(1000);
  }

  private dispose(): void {
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = undefined;
  }

  private onMessage(e: MessageEvent): void {
    if (typeof e.data !== "string") {
      this.close();
      return;
    }
    let parsed: ServerMessage;
    try {
      parsed = serverMessageSchema.parse(JSON.parse(e.data));
    } catch {
      this.close();
      return;
    }
    if (parsed.t === "pong") return;
    if (this.handlers.size === 0) {
      if (this.backlog.length < 256) this.backlog.push(parsed);
      return;
    }
    for (const h of [...this.handlers]) h(parsed);
  }

  private handleClose(code: number, reason: string): void {
    this.dispose();
    for (const h of [...this.closeHandlers]) h({ code, reason });
  }
}
