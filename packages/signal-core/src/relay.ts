import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { type IceServer, RELAY_MAX_TRANSFER_BYTES, type RelayStatus } from "@twocan/protocol";
import type { IceProvider } from "./ice.ts";
import type { IceGrant, IceRequest } from "./room.ts";

/**
 * Relay policy (D-045, D-046): a shared monthly pool kept under Cloudflare's free tier, and a
 * monthly allowance per browser. When either is used up, the room gets STUN only, so direct
 * transfers still work and the client explains why the relay is unavailable.
 */

export type RelayPolicy = {
  /** Hard stop for all relayed traffic in a calendar month (UTC). */
  poolBytes: number;
  /** Relayed bytes one browser may use per month. */
  allowanceBytes: number;
  /** Largest single relayed transfer; enforced by clients first (D-047). */
  transferBytes: number;
};

export const DEFAULT_RELAY_POLICY: RelayPolicy = {
  poolBytes: 900_000_000_000,
  allowanceBytes: 5_000_000_000,
  transferBytes: RELAY_MAX_TRANSFER_BYTES,
};

/** Where relay usage is counted. Async so the hosted service can keep it in a Durable Object. */
export interface RelayLedger {
  status(browserToken: string, relayConfigured: boolean): Promise<RelayStatus>;
  /** Charges `allowanceBytes` to the browser and `poolBytes` to the shared pool. */
  record(browserToken: string, allowanceBytes: number, poolBytes: number): Promise<void>;
  /** Raises the pool count to an outside measurement (TURN analytics), never lowers it. */
  reconcilePool(bytes: number): Promise<void>;
}

export const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

/** Browser tokens are hashed before they are stored. */
export const browserKey = (token: string): string =>
  bytesToHex(sha256(utf8ToBytes(`twocan/relay/${token}`))).slice(0, 32);

export function relayStatus(
  policy: RelayPolicy,
  poolUsed: number,
  browserUsed: number,
  relayConfigured: boolean,
): RelayStatus {
  const poolUsedPct = Math.min(100, Math.round((poolUsed / policy.poolBytes) * 1000) / 10);
  const allowanceLeft = Math.max(0, policy.allowanceBytes - browserUsed);
  const reason = !relayConfigured
    ? "not-configured"
    : poolUsed >= policy.poolBytes
      ? "pool"
      : allowanceLeft === 0
        ? "allowance"
        : null;
  return {
    available: reason === null,
    reason,
    poolUsedPct,
    allowanceLeft,
    transferLimit: Math.min(policy.transferBytes, allowanceLeft),
  };
}

export type LedgerState = { month: string; poolUsed: number; browsers: [string, number][] };

/** In-memory ledger for one process (self-hosting and tests). Bounded by `maxBrowsers`. */
export class MemoryRelayLedger implements RelayLedger {
  private month: string;
  private poolUsed = 0;
  private browsers = new Map<string, number>();

  constructor(
    private readonly policy: RelayPolicy = DEFAULT_RELAY_POLICY,
    private readonly now: () => number = Date.now,
    private readonly maxBrowsers = 200_000,
  ) {
    this.month = monthOf(now());
  }

  async status(browserToken: string, relayConfigured: boolean): Promise<RelayStatus> {
    this.roll();
    return relayStatus(
      this.policy,
      this.poolUsed,
      this.browsers.get(browserKey(browserToken)) ?? 0,
      relayConfigured,
    );
  }

  async record(browserToken: string, allowanceBytes: number, poolBytes: number): Promise<void> {
    this.roll();
    if (poolBytes > 0) this.poolUsed += poolBytes;
    if (!(allowanceBytes > 0)) return;
    const key = browserKey(browserToken);
    if (!this.browsers.has(key) && this.browsers.size >= this.maxBrowsers) return;
    this.browsers.set(key, (this.browsers.get(key) ?? 0) + allowanceBytes);
  }

  async reconcilePool(bytes: number): Promise<void> {
    this.roll();
    this.poolUsed = Math.max(this.poolUsed, bytes);
  }

  private roll(): void {
    const month = monthOf(this.now());
    if (month === this.month) return;
    this.month = month;
    this.poolUsed = 0;
    this.browsers.clear();
  }
}

/** True if any server is a TURN relay. */
export const hasTurn = (ice: readonly IceServer[]): boolean =>
  ice.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => u.startsWith("turn")));

/** Keeps only STUN URLs, for when the relay is unavailable. */
export function stunOnly(ice: readonly IceServer[]): IceServer[] {
  const out: IceServer[] = [];
  for (const s of ice) {
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => u.startsWith("stun:"));
    if (urls.length > 0) out.push({ urls });
  }
  return out;
}

/**
 * Issues ICE servers under the relay policy. When the pool or the browser's allowance is used
 * up, no TURN credential is minted at all; the client gets STUN only and the reason.
 */
export async function grantIce(
  provider: IceProvider,
  ledger: RelayLedger,
  request: IceRequest,
  stunFallback: IceServer[],
): Promise<IceGrant> {
  const before = await ledger.status(request.browserToken, true);
  if (!before.available) return { ice: stunFallback, relay: before };
  const ice = await provider.issue(request);
  if (hasTurn(ice)) return { ice, relay: before };
  return { ice, relay: await ledger.status(request.browserToken, false) };
}
