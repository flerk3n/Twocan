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

/** Signal server WebSocket protocol (docs/ARCHITECTURE.md §6). JSON text frames, `t` discriminates. */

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
});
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
  }),
  server("joined", {
    roomId: roomIdSchema,
    sid: sidSchema,
    token: tokenSchema,
    ice: iceServersSchema,
  }),
  server("peer-joined", { sid: sidSchema }),
  server("peer-left", {}),
  server("peer-back", {}),
  server("signal", { payload }),
  server("intruder", {}),
  server("ice", { ice: iceServersSchema }),
  server("room-closed", { reason: z.enum(ROOM_CLOSED_REASONS) }),
  server("error", { code: errorCode }),
  server("pong", {}),
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
