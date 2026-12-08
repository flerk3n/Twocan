import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Rate limits are keyed by a hash of the client's network, never the raw address (SEC-7):
 * `HMAC(salt, network)` where the salt rotates daily. IPv6 addresses are reduced to their /64,
 * since one home or phone usually owns a whole /64.
 *
 * With one process (self-hosting) the salt is random and lives only in memory. Where many
 * isolates must agree (Cloudflare), pass a `secret`; the daily salt is then `HMAC(secret, day)`.
 */
export function networkOf(ip: string): string {
  const addr = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped) return mapped[1] as string;
  if (!addr.includes(":")) return addr;
  const groups = expandIPv6(addr);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : addr;
}

function expandIPv6(addr: string): string[] | null {
  const [head, tail, extra] = addr.split("::");
  if (extra !== undefined) return null;
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  if (tail === undefined && h.length !== 8) return null;
  const fill = 8 - h.length - t.length;
  if (fill < 0) return null;
  const groups = [...h, ...Array(tail === undefined ? 0 : fill).fill("0"), ...t];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.replace(/^0+(?=.)/, ""));
}

export class NetworkKeyer {
  private salt: Uint8Array;
  private day: number;

  constructor(
    private readonly now: () => number,
    private readonly randomBytes: (n: number) => Uint8Array,
    private readonly secret?: string,
  ) {
    this.day = this.dayOf(now());
    this.salt = this.saltFor(this.day);
  }

  key(ip: string): string {
    const day = this.dayOf(this.now());
    if (day !== this.day) {
      this.day = day;
      this.salt = this.saltFor(day);
    }
    return bytesToHex(hmac(sha256, this.salt, utf8ToBytes(networkOf(ip)))).slice(0, 32);
  }

  private saltFor(day: number): Uint8Array {
    if (!this.secret) return this.randomBytes(32);
    return hmac(sha256, utf8ToBytes(this.secret), utf8ToBytes(`twocan/network-salt/${day}`));
  }

  private dayOf(ms: number): number {
    return Math.floor(ms / 86_400_000);
  }
}
