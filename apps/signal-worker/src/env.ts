import type { NameplateRegistry } from "./nameplate-registry.ts";
import type { RelayLedgerObject } from "./relay-ledger.ts";
import type { RoomObject } from "./room-object.ts";

/** Bindings from `wrangler.jsonc`. Secrets are optional so local dev works without them. */
export type Env = {
  ROOMS: DurableObjectNamespace<RoomObject>;
  NAMEPLATES: DurableObjectNamespace<NameplateRegistry>;
  RELAY: DurableObjectNamespace<RelayLedgerObject>;
  RL_CREATE: RateLimit;
  RL_JOIN: RateLimit;
  RL_CODE: RateLimit;
  /** Comma-separated origins allowed to open WebSockets. */
  ALLOWED_ORIGINS: string;
  /** Cloudflare Realtime TURN key (dashboard → Realtime → TURN). Without them: STUN only. */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Secret for daily network-hash salts, so all isolates agree. Random per isolate if unset. */
  NETWORK_SALT?: string;
};

/** Internal headers from the routing Worker to a room. Clients cannot set them: the Worker overwrites them. */
export const H_NETWORK = "x-twocan-network";
export const H_NAMEPLATE = "x-twocan-nameplate";
export const H_ROOM = "x-twocan-room";
