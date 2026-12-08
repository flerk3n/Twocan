/**
 * Token buckets keyed by string (docs/ARCHITECTURE.md §6, SEC-5). Memory is bounded: once the
 * table passes `maxKeys`, buckets that have refilled completely are dropped (they carry no
 * information), and if that is not enough the oldest are dropped.
 */
export type BucketRule = {
  /** Burst size. */
  capacity: number;
  /** Tokens added per millisecond. */
  refillPerMs: number;
};

export const perWindow = (count: number, windowMs: number): BucketRule => ({
  capacity: count,
  refillPerMs: count / windowMs,
});

type Bucket = { tokens: number; at: number };

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly rule: BucketRule,
    private readonly now: () => number,
    private readonly maxKeys = 100_000,
  ) {}

  /** Takes `cost` tokens for `key`. Returns false, taking nothing, if there are not enough. */
  take(key: string, cost = 1): boolean {
    const now = this.now();
    const b = this.refilled(key, now);
    if (b.tokens < cost) {
      this.buckets.set(key, b);
      return false;
    }
    b.tokens -= cost;
    this.buckets.delete(key);
    this.buckets.set(key, b); // Re-insert so Map order tracks recency.
    if (this.buckets.size > this.maxKeys) this.prune(now);
    return true;
  }

  private refilled(key: string, now: number): Bucket {
    const b = this.buckets.get(key);
    if (!b) return { tokens: this.rule.capacity, at: now };
    const tokens = Math.min(this.rule.capacity, b.tokens + (now - b.at) * this.rule.refillPerMs);
    return { tokens, at: now };
  }

  private prune(now: number): void {
    for (const [key, b] of this.buckets) {
      if (b.tokens + (now - b.at) * this.rule.refillPerMs >= this.rule.capacity)
        this.buckets.delete(key);
    }
    const excess = this.buckets.size - this.maxKeys;
    if (excess <= 0) return;
    let i = 0;
    for (const key of this.buckets.keys()) {
      if (i++ >= excess) break;
      this.buckets.delete(key);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}

/** Default limits per hashed network (docs/ARCHITECTURE.md §6). */
export type Limits = {
  creates: BucketRule;
  joins: BucketRule;
  codeJoins: BucketRule;
  /** Per socket. */
  messages: BucketRule;
  socketsPerNetwork: number;
};

export const DEFAULT_LIMITS: Limits = {
  creates: perWindow(30, 10 * 60_000),
  joins: perWindow(60, 10 * 60_000),
  codeJoins: perWindow(20, 10 * 60_000),
  messages: { capacity: 50, refillPerMs: 10 / 1000 },
  socketsPerNetwork: 20,
};
