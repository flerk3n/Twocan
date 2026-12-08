import { DurableObject } from "cloudflare:workers";
import {
  type ConnectIntent,
  type ErrorCode,
  PING_TEXT,
  PONG_TEXT,
  type ServerMessage,
} from "@twocan/protocol";
import {
  CLOSE_POLICY,
  cloudflareIceProvider,
  DEFAULT_LIMITS,
  grantIce,
  type IceProvider,
  parseClientMessage,
  RateLimiter,
  Room,
  type RoomHost,
  type RoomState,
  stunOnlyProvider,
} from "@twocan/signal-core";
import { type Env, H_NAMEPLATE, H_NETWORK, H_ROOM } from "./env.ts";

/** Stored on each WebSocket so it survives hibernation. */
type Attachment = { conn: string; intent: ConnectIntent; network: string };

/**
 * One Durable Object per room (D-042, D-063). Runs the shared `Room` logic. WebSockets use the
 * Hibernation API, so an idle room costs nothing; keepalives are answered by the runtime.
 */
export class RoomObject extends DurableObject<Env> {
  private room: Room | null = null;
  private roomId: string | null = null;
  private nameplate: number | null = null;
  private readonly ice: IceProvider;
  /** Per-socket message limits. In memory only: reset by hibernation, which is acceptable. */
  private readonly limiters = new Map<string, RateLimiter>();
  /** Events are handled one at a time, including across awaits on outside fetches. */
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ice =
      env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN
        ? cloudflareIceProvider({
            keyId: env.TURN_KEY_ID,
            apiToken: env.TURN_KEY_API_TOKEN,
            // Tag credentials by room so relay usage can be read and capped per room (D-061).
            quotaKey: (r) => `room:${r.roomId}`,
          })
        : stunOnlyProvider();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING_TEXT, PONG_TEXT));
    ctx.blockConcurrencyWhile(async () => {
      const state = await ctx.storage.get<RoomState>("state");
      if (state) {
        this.roomId = state.roomId;
        this.room = Room.restore(state, this.host());
      }
    });
  }

  /** Accepts a WebSocket routed here by the Worker. */
  override async fetch(request: Request): Promise<Response> {
    const network = request.headers.get(H_NETWORK) ?? "unknown";
    const roomId = request.headers.get(H_ROOM);
    const nameplate = request.headers.get(H_NAMEPLATE);
    const intentRaw = request.headers.get("x-twocan-intent");
    if (!roomId || !intentRaw) return new Response("bad request", { status: 400 });
    this.roomId ??= roomId;
    if (nameplate) this.nameplate = Number(nameplate);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    const conn = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [conn]);
    server.serializeAttachment({
      conn,
      intent: JSON.parse(intentRaw),
      network,
    } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.enqueue(() => this.onMessage(ws, message));
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    try {
      ws.close(
        code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code) ? code : 1000,
        reason,
      );
    } catch {
      // Already closed.
    }
    return this.enqueue(() => {
      if (a) {
        this.limiters.delete(a.conn);
        this.room?.disconnect(a.conn);
      }
    });
  }

  override webSocketError(ws: WebSocket): Promise<void> {
    return this.webSocketClose(ws, 1011, "error");
  }

  override alarm(): Promise<void> {
    return this.enqueue(() => this.room?.alarm());
  }

  private enqueue(fn: () => unknown): Promise<void> {
    const run = this.queue.then(fn).then(() => {});
    this.queue = run.catch(() => {});
    return run;
  }

  private async onMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    let limiter = this.limiters.get(a.conn);
    if (!limiter) {
      limiter = new RateLimiter(DEFAULT_LIMITS.messages, Date.now, 1);
      this.limiters.set(a.conn, limiter);
    }
    if (!limiter.take("m")) return this.refuse(a.conn, "E_RATE_LIMITED");
    const parsed = parseClientMessage(typeof message === "string" ? message : null);
    if (!parsed.ok) return this.refuse(a.conn, parsed.code);
    const msg = parsed.message;

    const room = this.room;
    if (room?.roleOf(a.conn)) return room.receive(a.conn, msg);

    if (msg.t === "create" && a.intent.kind === "create" && !room) {
      if (this.roomId === null || this.nameplate === null) return this.refuse(a.conn, "E_INTERNAL");
      try {
        this.room = await Room.create(
          {
            roomId: this.roomId,
            nameplate: this.nameplate,
            conn: a.conn,
            browserToken: msg.browserToken,
          },
          this.host(),
        );
      } catch {
        await this.env.NAMEPLATES.getByName("global").release(this.nameplate, this.roomId);
        return this.refuse(a.conn, "E_SIGNAL_UNREACHABLE");
      }
      return;
    }
    const joinsHere =
      (a.intent.kind === "room" &&
        (msg.t === "join" || msg.t === "rejoin") &&
        msg.roomId === a.intent.roomId) ||
      (a.intent.kind === "code" && msg.t === "join-code" && msg.nameplate === a.intent.nameplate);
    if (!joinsHere) return this.refuse(a.conn, "E_INTERNAL");
    if (!room) return this.refuse(a.conn, "E_ROOM_NOT_FOUND");
    try {
      await room.admit(a.conn, msg);
    } catch {
      return this.refuse(a.conn, "E_SIGNAL_UNREACHABLE");
    }
  }

  private socket(conn: string): WebSocket | undefined {
    return this.ctx.getWebSockets(conn)[0];
  }

  private refuse(conn: string, code: ErrorCode): void {
    const ws = this.socket(conn);
    if (!ws) return;
    try {
      ws.send(JSON.stringify({ t: "error", code } satisfies ServerMessage));
      ws.close(CLOSE_POLICY, code);
    } catch {
      // Socket already gone.
    }
  }

  private host(): RoomHost {
    return {
      send: (conn, message) => {
        try {
          this.socket(conn)?.send(JSON.stringify(message));
        } catch {
          // Socket already gone; the close event will follow.
        }
      },
      close: (conn, code, reason) => {
        try {
          this.socket(conn)?.close(code, reason);
        } catch {
          // Already closed.
        }
      },
      setAlarm: (at) => {
        if (at === null) void this.ctx.storage.deleteAlarm();
        else void this.ctx.storage.setAlarm(at);
      },
      persist: (state) => {
        if (state === null) {
          this.room = null;
          void this.ctx.storage.deleteAll();
        } else {
          void this.ctx.storage.put("state", state);
        }
      },
      releaseNameplate: (n, roomId) => {
        this.ctx.waitUntil(this.env.NAMEPLATES.getByName("global").release(n, roomId));
      },
      issueIce: (request) =>
        grantIce(this.ice, this.env.RELAY.getByName("global"), request, [
          { urls: ["stun:stun.cloudflare.com:3478"] },
        ]),
      recordRelay: (browserToken, allowanceBytes, poolBytes) => {
        this.ctx.waitUntil(
          this.env.RELAY.getByName("global").record(browserToken, allowanceBytes, poolBytes),
        );
      },
      // Aggregate outcome analytics arrive with Workers Analytics Engine (M4).
      report: () => {},
      now: Date.now,
      randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
      count: () => {},
    };
  }
}
