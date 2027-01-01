import {
  type ConnectIntent,
  type ErrorCode,
  PROTOCOL_VERSION,
  parseConnectIntent,
  SIGNAL_PATH,
} from "@twocan/protocol";
import { NetworkKeyer, Room } from "@twocan/signal-core";
import { Hono } from "hono";
import { type Env, H_NAMEPLATE, H_NETWORK, H_ROOM } from "./env.ts";

export type { Env } from "./env.ts";

let keyer: NetworkKeyer | undefined;
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** Network hash for rate limiting. The raw address is never stored or forwarded. */
function networkKey(env: Env, ip: string): string {
  keyer ??= new NetworkKeyer(Date.now, random, env.NETWORK_SALT);
  return keyer.key(ip);
}

/** Accepts a WebSocket just to explain why it cannot continue, as clients expect. */
function refuseSocket(code: ErrorCode): Response {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
  server.accept();
  server.send(JSON.stringify({ t: "error", code }));
  server.close(1008, code);
  return new Response(null, { status: 101, webSocket: client });
}

async function routeSocket(request: Request, env: Env, intent: ConnectIntent): Promise<Response> {
  const network = networkKey(env, request.headers.get("CF-Connecting-IP") ?? "unknown");
  const headers = new Headers(request.headers);
  // Never trust these from the client.
  for (const h of [H_NETWORK, H_NAMEPLATE, H_ROOM, "x-twocan-intent"]) headers.delete(h);
  headers.set(H_NETWORK, network);
  headers.set("x-twocan-intent", JSON.stringify(intent));

  let roomId: string;
  switch (intent.kind) {
    case "create": {
      if (!(await env.RL_CREATE.limit({ key: network })).success)
        return refuseSocket("E_RATE_LIMITED");
      roomId = Room.newRoomId(random);
      const nameplate = await env.NAMEPLATES.getByName("global").allocate(roomId);
      if (nameplate === null) return refuseSocket("E_RATE_LIMITED");
      headers.set(H_NAMEPLATE, String(nameplate));
      break;
    }
    case "room":
      if (!(await env.RL_JOIN.limit({ key: network })).success)
        return refuseSocket("E_RATE_LIMITED");
      roomId = intent.roomId;
      break;
    case "rejoin":
      // Apart from joins: people behind one address (mobile networks, offices) must be able to
      // continue their transfers whatever others there do. The room checks the member's token.
      if (!(await env.RL_REJOIN.limit({ key: network })).success)
        return refuseSocket("E_RATE_LIMITED");
      roomId = intent.roomId;
      break;
    case "code": {
      if (!(await env.RL_CODE.limit({ key: network })).success)
        return refuseSocket("E_RATE_LIMITED");
      const found = await env.NAMEPLATES.getByName("global").lookup(intent.nameplate);
      if (!found) return refuseSocket("E_ROOM_NOT_FOUND");
      roomId = found;
      break;
    }
  }
  headers.set(H_ROOM, roomId);
  return env.ROOMS.getByName(roomId).fetch(new Request(request, { headers }));
}

export const app = new Hono<{ Bindings: Env }>();

app.get("/healthz", (c) =>
  c.json({ ok: true, service: "signal", runtime: "cloudflare", protocol: PROTOCOL_VERSION }),
);

app.get(SIGNAL_PATH, async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket")
    return c.text("expected websocket", 426);
  const allowed = c.env.ALLOWED_ORIGINS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = c.req.header("Origin") ?? "";
  if (allowed.length > 0 && !allowed.includes(origin)) return c.text("forbidden", 403);
  const intent = parseConnectIntent(new URL(c.req.url));
  if (!intent) return c.text("bad request", 400);
  return routeSocket(c.req.raw, c.env, intent);
});

app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
