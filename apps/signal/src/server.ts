import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { MAX_SIGNAL_MESSAGE_BYTES, SIGNAL_PATH } from "@twocan/protocol";
import {
  cloudflareIceProvider,
  coturnIceProvider,
  DEFAULT_LIMITS,
  type IceProvider,
  type Limits,
  perWindow,
  type Scheduler,
  SignalHub,
  stunOnlyProvider,
} from "@twocan/signal-core";
import { type WebSocket, WebSocketServer } from "ws";
import { createApp } from "./app.ts";
import type { Config } from "./config.ts";
import { CounterMetrics } from "./metrics.ts";

/** Node `setTimeout` caps delays at about 24.8 days; room deadlines are far below that. */
class TimerScheduler implements Scheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  set(id: string, at: number, fn: () => void): void {
    this.clear(id);
    const t = setTimeout(
      () => {
        this.timers.delete(id);
        fn();
      },
      Math.max(0, at - Date.now()),
    );
    t.unref();
    this.timers.set(id, t);
  }

  clear(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  clearAll(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

function iceProvider(config: Config): IceProvider {
  if (config.CLOUDFLARE_TURN_KEY_ID && config.CLOUDFLARE_TURN_API_TOKEN) {
    return cloudflareIceProvider({
      keyId: config.CLOUDFLARE_TURN_KEY_ID,
      apiToken: config.CLOUDFLARE_TURN_API_TOKEN,
      quotaKey: (r) => `room:${r.roomId}`,
    });
  }
  if (!config.TURN_SECRET) return stunOnlyProvider(config.STUN_URLS);
  return coturnIceProvider({
    secret: config.TURN_SECRET,
    stunUrls: config.STUN_URLS,
    turnUrls: config.TURN_URLS,
    now: Date.now,
    // Not an identifier of the person: a random label per credential.
    label: () => randomUUID(),
  });
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}

export type RunningServer = {
  port: number;
  close(): Promise<void>;
};

function limitsFrom(config: Config): Limits {
  const { CREATES_PER_10_MIN: creates, JOINS_PER_10_MIN: joins } = config;
  return {
    ...DEFAULT_LIMITS,
    ...(creates ? { creates: perWindow(creates, 10 * 60_000) } : {}),
    ...(joins ? { joins: perWindow(joins, 10 * 60_000) } : {}),
  };
}

/** Starts the self-hosted signal server: HTTP routes plus the WebSocket endpoint. */
export function startServer(
  config: Config,
  overrides: { limits?: Limits } = {},
): Promise<RunningServer> {
  const metrics = new CounterMetrics();
  const sockets = new Map<string, WebSocket>();
  const scheduler = new TimerScheduler();
  const hub = new SignalHub({
    sockets: {
      send: (conn, text) => sockets.get(conn)?.send(text),
      close: (conn, code, reason) => sockets.get(conn)?.close(code, reason),
    },
    scheduler,
    ice: iceProvider(config),
    metrics,
    limits: overrides.limits ?? limitsFrom(config),
  });
  const app = createApp({
    metrics: config.METRICS
      ? () => metrics.render({ twocan_rooms: hub.roomCount, twocan_sockets: sockets.size })
      : undefined,
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SIGNAL_MESSAGE_BYTES });
  const allowed = new Set(config.ALLOWED_ORIGINS);

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://signal.local");
    const origin = req.headers.origin ?? "";
    if (url.pathname !== SIGNAL_PATH || (allowed.size > 0 && !allowed.has(origin))) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = randomUUID();
      sockets.set(conn, ws);
      ws.on("message", (data, isBinary) => {
        // Text frames only; binary frames are refused like any malformed message.
        void hub.message(conn, isBinary ? null : data.toString("utf8"));
      });
      ws.on("close", () => {
        sockets.delete(conn);
        hub.close(conn);
      });
      ws.on("error", () => ws.terminate());
      hub.open(conn, url, clientIp(req, config.TRUST_PROXY));
    });
  };

  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
      resolve({
        port: info.port,
        close: () =>
          new Promise<void>((done) => {
            scheduler.clearAll();
            for (const ws of sockets.values()) ws.terminate();
            wss.close();
            (server as Server).close(() => done());
          }),
      });
    }) as Server;
    server.on("upgrade", onUpgrade);
  });
}
