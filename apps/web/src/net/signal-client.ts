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
const REJOIN_TIMEOUT_MS = 5_000;
const PONG_TIMEOUT_MS = 2_000;
const MAX_RETRY_MS = 5_000;
const MAX_UNSENT = 64;

export function signalBaseUrl(): string {
  const configured = import.meta.env.VITE_SIGNAL_URL as string | undefined;
  if (configured) return configured.replace(/^http/, "ws");
  return "ws://localhost:8787";
}

/**
 * One WebSocket to the signal server. Server messages are validated
 * before anyone sees them; anything invalid closes the socket.
 */
export class SignalClient {
  private handlers = new Set<(m: ServerMessage) => void>();
  private closeHandlers = new Set<(info: { code: number; reason: string }) => void>();
  private keepalive?: ReturnType<typeof setInterval>;
  private backlog: ServerMessage[] = [];
  /** Set once a transfer runs: a lost socket is replaced instead of reported. */
  private room?: { roomId: string; token: string };
  private rejoining?: Promise<void>;
  /** Sent while there was no socket. */
  private readonly unsent: string[] = [];
  private closed = false;
  private onPong?: () => void;

  private constructor(
    private ws: WebSocket,
    private readonly base: string,
  ) {
    this.listen(ws);
    this.keepalive = setInterval(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(PING_TEXT);
    }, KEEPALIVE_MS);
  }

  /** Opens a socket for `query` (`""`, `?room=…` or `?code=…`). */
  static async connect(query: string, base = signalBaseUrl()): Promise<SignalClient> {
    return new SignalClient(await openSocket(query, base), base);
  }

  /** From now on, returns to this room whenever the socket is lost. */
  hold(room: { roomId: string; token: string }): void {
    this.room = room;
  }

  /**
   * Replaces the socket and returns to the held room. Keeps trying while the network is away;
   * rejects once the room is gone or the client is closed.
   */
  rejoin(): Promise<void> {
    this.rejoining ??= this.rejoinRoom().finally(() => {
      this.rejoining = undefined;
    });
    return this.rejoining;
  }

  /** Whether the server still answers on the current socket. */
  async responds(): Promise<boolean> {
    if (this.rejoining || this.ws.readyState !== WebSocket.OPEN) return false;
    const answered = new Promise<boolean>((resolve) => {
      this.onPong = () => resolve(true);
      setTimeout(() => resolve(false), PONG_TIMEOUT_MS);
    });
    this.ws.send(PING_TEXT);
    return answered;
  }

  send(message: Outgoing): void {
    const text = JSON.stringify({ ...message, v: PROTOCOL_VERSION });
    if (this.rejoining) {
      if (this.unsent.length < MAX_UNSENT) this.unsent.push(text);
    } else if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
  }

  private listen(ws: WebSocket): void {
    // Events of a socket that has been replaced no longer matter.
    ws.addEventListener("message", (e) => {
      if (ws === this.ws) this.onMessage(e);
    });
    ws.addEventListener("close", (e) => {
      if (ws === this.ws) this.handleClose(e.code, e.reason);
    });
  }

  private async rejoinRoom(): Promise<void> {
    const { room } = this;
    if (!room) throw new TwocanError("E_SIGNAL_LOST", "no room to return to");
    for (let tries = 0; !this.closed; tries++) {
      if (tries > 0) await pause(Math.min(1_000 * tries, MAX_RETRY_MS));
      if (this.closed) break;
      let ws: WebSocket;
      try {
        ws = await openSocket(`?rejoin=${room.roomId}`, this.base, REJOIN_TIMEOUT_MS);
      } catch {
        continue;
      }
      if (this.closed) {
        ws.close(1000);
        break;
      }
      const reply = firstReply(ws);
      const old = this.ws;
      this.ws = ws;
      this.listen(ws);
      old.close(1000);
      ws.send(
        JSON.stringify({
          t: "rejoin",
          roomId: room.roomId,
          token: room.token,
          v: PROTOCOL_VERSION,
        }),
      );
      const answer = await reply;
      if (answer === "rejoined") {
        for (const text of this.unsent.splice(0)) ws.send(text);
        return;
      }
      if (answer === "refused") throw new TwocanError("E_ROOM_NOT_FOUND", "the room is gone");
    }
    throw new TwocanError("E_SIGNAL_LOST", "signal client closed");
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
    this.closed = true;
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
    if (parsed.t === "pong") this.onPong?.();
    if (parsed.t === "pong" || parsed.t === "rejoined") return;
    if (this.handlers.size === 0) {
      if (this.backlog.length < 256) this.backlog.push(parsed);
      return;
    }
    for (const h of [...this.handlers]) h(parsed);
  }

  private handleClose(code: number, reason: string): void {
    if (this.room && !this.closed) {
      // During `rejoin`, its own loop deals with this.
      if (!this.rejoining) this.rejoin().catch(() => this.end(code, reason));
      return;
    }
    this.end(code, reason);
  }

  private end(code: number, reason: string): void {
    this.dispose();
    for (const h of [...this.closeHandlers]) h({ code, reason });
  }
}

function openSocket(
  query: string,
  base: string,
  timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${base}${SIGNAL_PATH}${query}`);
    } catch (cause) {
      reject(new TwocanError("E_SIGNAL_UNREACHABLE", "bad signal URL", { cause }));
      return;
    }
    const fail = () => {
      clearTimeout(timer);
      ws.close();
      reject(new TwocanError("E_SIGNAL_UNREACHABLE", "cannot reach the signal server"));
    };
    const timer = setTimeout(fail, timeoutMs);
    ws.addEventListener("error", fail, { once: true });
    ws.addEventListener("close", fail, { once: true });
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true },
    );
  });
}

/** How the server answers `rejoin`. Anything but a clear refusal is worth another try. */
function firstReply(ws: WebSocket): Promise<"rejoined" | "refused" | "unclear"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("unclear"), REJOIN_TIMEOUT_MS);
    ws.addEventListener("close", () => resolve("unclear"), { once: true });
    ws.addEventListener(
      "message",
      (e) => {
        clearTimeout(timer);
        let parsed: ServerMessage | undefined;
        try {
          parsed = serverMessageSchema.parse(JSON.parse(e.data as string));
        } catch {
          return resolve("unclear");
        }
        if (parsed.t === "rejoined") resolve("rejoined");
        else if (parsed.t === "error" && parsed.code !== "E_RATE_LIMITED") resolve("refused");
        else resolve("unclear");
      },
      { once: true },
    );
  });
}

/** Waits, but no longer than until the browser says it is online again. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    addEventListener("online", done);
  });
}
