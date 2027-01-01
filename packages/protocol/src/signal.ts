import { z } from "zod";
import {
  DURATION_BAND_EDGES,
  FILES_BAND_EDGES,
  SIZE_BAND_EDGES,
  SPEED_BAND_EDGES,
} from "./bands.ts";
import { ERROR_CODES } from "./errors.ts";
import { roomIdSchema, sidSchema, tokenSchema } from "./ids.ts";
import { MAX_NAMEPLATE, MAX_SIGNAL_PAYLOAD_CHARS } from "./limits.ts";

/** Signal server WebSocket protocol. JSON text frames, `t` discriminates. */

const version = z.int().min(1).max(1000);
const nameplate = z.int().min(1).max(MAX_NAMEPLATE);
/** Opaque to the server: CPace messages, key confirmations, sealed SDP and ICE. */
const payload = z
  .string()
  .min(1)
  .max(MAX_SIGNAL_PAYLOAD_CHARS)
  .regex(/^[A-Za-z0-9_-]+$/);
const errorCode = z.enum(ERROR_CODES);

const band = (edges: readonly number[]) => z.int().min(0).max(edges.length);

export const iceServerSchema = z.strictObject({
  urls: z.union([
    z.string().regex(/^(stun|turns?):/),
    z
      .array(z.string().regex(/^(stun|turns?):/))
      .min(1)
      .max(16),
  ]),
  username: z.string().max(512).optional(),
  credential: z.string().max(512).optional(),
});
export const iceServersSchema = z.array(iceServerSchema).max(8);
export type IceServer = z.infer<typeof iceServerSchema>;

/**
 * Whether relay (TURN) servers were included, and why not. `poolUsedPct` feeds
 * the meter shown only to relay users; `allowanceLeft` is this browser's remaining bytes this
 * month; `transferLimit` is the most one relayed transfer may carry.
 */
export const relayStatusSchema = z.strictObject({
  available: z.boolean(),
  reason: z.enum(["pool", "allowance", "not-configured"]).nullable(),
  poolUsedPct: z.number().min(0).max(100),
  allowanceLeft: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  transferLimit: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type RelayStatus = z.infer<typeof relayStatusSchema>;

export const CONNECTION_TYPES = ["direct", "relay-udp", "relay-tcp", "relay-tls", "none"] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];

export const reportSchema = z.strictObject({
  outcome: z.enum(["completed", "failed", "cancelled", "declined"]),
  code: errorCode.optional(),
  role: z.enum(["sender", "receiver"]),
  connection: z.enum(CONNECTION_TYPES),
  tier: z.enum(["full", "reduced"]),
  sizeBand: band(SIZE_BAND_EDGES),
  speedBand: band(SPEED_BAND_EDGES),
  durationBand: band(DURATION_BAND_EDGES),
  filesBand: band(FILES_BAND_EDGES),
  relayedBand: band(SIZE_BAND_EDGES),
  /**
   * Relayed bytes in 10 MB units, rounded up. Coarse on purpose: enough to charge the relay
   * allowance without revealing exact sizes. 0 for direct transfers.
   */
  relayedUnits: z.int().min(0).max(100_000),
});

/** Size of one `relayedUnits` step. */
export const RELAY_UNIT_BYTES = 10_000_000;
export type Report = z.infer<typeof reportSchema>;

const client = <T extends string, S extends z.ZodRawShape>(t: T, shape: S) =>
  z.strictObject({ t: z.literal(t), v: version, ...shape });

export const clientMessageSchema = z.discriminatedUnion("t", [
  client("create", { browserToken: tokenSchema }),
  client("join", { roomId: roomIdSchema, browserToken: tokenSchema }),
  client("join-code", { nameplate, browserToken: tokenSchema }),
  client("rejoin", { roomId: roomIdSchema, token: tokenSchema }),
  client("signal", { payload }),
  client("reject", { reason: z.enum(["bad-key", "declined"]) }),
  /** Sender only: key confirmation succeeded. The room stops accepting joins and frees its nameplate. */
  client("confirmed", {}),
  client("refresh-ice", {}),
  client("close", {}),
  client("report", { report: reportSchema }),
  client("ping", {}),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

const server = <T extends string, S extends z.ZodRawShape>(t: T, shape: S) =>
  z.strictObject({ t: z.literal(t), ...shape });

export const ROOM_CLOSED_REASONS = [
  "expired",
  "cancelled",
  "too-many-failures",
  "sender-gone",
  "receiver-gone",
] as const;

export const serverMessageSchema = z.discriminatedUnion("t", [
  server("created", {
    roomId: roomIdSchema,
    nameplate,
    expiresAt: z.int().positive(),
    token: tokenSchema,
    ice: iceServersSchema,
    relay: relayStatusSchema,
  }),
  server("joined", {
    roomId: roomIdSchema,
    sid: sidSchema,
    token: tokenSchema,
    ice: iceServersSchema,
    relay: relayStatusSchema,
  }),
  /**
   * Reply to `rejoin`: the slot is restored. `sid` is set once a receiver has joined, so a sender
   * that missed `peer-joined` while away can still run the handshake.
   */
  server("rejoined", {
    roomId: roomIdSchema,
    sid: sidSchema.nullable(),
    peerConnected: z.boolean(),
  }),
  server("peer-joined", { sid: sidSchema }),
  server("peer-left", {}),
  server("peer-back", {}),
  server("signal", { payload }),
  server("intruder", {}),
  server("ice", { ice: iceServersSchema, relay: relayStatusSchema }),
  server("room-closed", { reason: z.enum(ROOM_CLOSED_REASONS) }),
  server("error", { code: errorCode }),
  server("pong", {}),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;

/**
 * WebSocket endpoint. The query string says which room the socket belongs to, because hosted
 * rooms are routed to a Durable Object before the first message is read:
 *   /v1/ws            create a room
 *   /v1/ws?room=<id>  join or rejoin a room by id
 *   /v1/ws?code=<n>   join by nameplate
 */
export const SIGNAL_PATH = "/v1/ws";

export type ConnectIntent =
  | { kind: "create" }
  | { kind: "room"; roomId: string }
  /** A member coming back. Only `rejoin`, which needs the member's token, is accepted. */
  | { kind: "rejoin"; roomId: string }
  | { kind: "code"; nameplate: number };

export function parseConnectIntent(url: URL): ConnectIntent | null {
  if (url.pathname !== SIGNAL_PATH) return null;
  const params = [...url.searchParams.keys()];
  if (params.length === 0) return { kind: "create" };
  if (params.length !== 1) return null;
  const room = url.searchParams.get("room");
  if (room !== null)
    return roomIdSchema.safeParse(room).success ? { kind: "room", roomId: room } : null;
  const rejoin = url.searchParams.get("rejoin");
  if (rejoin !== null)
    return roomIdSchema.safeParse(rejoin).success ? { kind: "rejoin", roomId: rejoin } : null;
  const code = url.searchParams.get("code");
  if (code !== null && /^[1-9]\d{0,4}$/.test(code)) {
    const nameplate = Number(code);
    return nameplate <= MAX_NAMEPLATE ? { kind: "code", nameplate } : null;
  }
  return null;
}

/**
 * Keepalives are sent as these exact strings, so the hosted server can answer them without
 * waking its Durable Object.
 */
export const PING_TEXT = '{"t":"ping","v":1}';
export const PONG_TEXT = '{"t":"pong"}';
