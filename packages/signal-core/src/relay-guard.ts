import type { IceServer } from "@twocan/protocol";

/**
 * Server-side relay limits, for a relay that bills by the byte and has no spending cap.
 *
 * What clients report cannot be trusted, so the guard reads the relay provider's own usage
 * numbers while any credential is live. It withdraws a room's credentials when that room has
 * carried far more than one transfer may, and every credential when the shared pool is used up.
 * If usage cannot be read for a while, the relay closes: unmeasured traffic could cost money.
 *
 * Both reading and revoking are slow (see `REACTION_MINUTES`), so the pool closes early when
 * usage is rising quickly, by as much as could still arrive before the relay goes quiet.
 */

export type RelayUsage = {
  /** Bytes billed across the whole account in the last `USAGE_WINDOW_MS`. */
  totalBytes: number;
  /** The busiest recent minute, across the account. */
  peakMinuteBytes: number;
  /** Bytes billed per credential tag, for every room that can still hold a live credential. */
  byTag: ReadonlyMap<string, number>;
};

export interface RelayMeter {
  measure(now: number): Promise<RelayUsage>;
  /** Ends a credential and its connections. Resolves if it is already gone. */
  revoke(username: string): Promise<void>;
}

export type LiveCredential = { username: string; tag: string; expiresAt: number };

export type GuardState = {
  /** Last measured total. Null until the first measurement. */
  usedBytes: number | null;
  /** Where the total could end up if the relay closed now. */
  projectedBytes: number;
  /** When measuring started to fail; null while it works. */
  failingSince: number | null;
  /** Keep measuring until then, because usage shows up late. */
  settleUntil: number;
};

export interface GuardStore {
  load(): Promise<GuardState | undefined>;
  save(state: GuardState): Promise<void>;
  credentials(): Promise<LiveCredential[]>;
  addCredential(credential: LiveCredential): Promise<void>;
  removeCredentials(usernames: string[]): Promise<void>;
  /** Tags that may not get a credential again, with the time the block ends. */
  blocked(): Promise<ReadonlyMap<string, number>>;
  block(tag: string, until: number): Promise<void>;
  unblock(tags: string[]): Promise<void>;
}

export type GuardLimits = {
  /** Hard stop for the account over any `USAGE_WINDOW_MS`. */
  poolBytes: number;
  /** Hard stop for one room, as billed: file bytes plus roughly 12% of network overhead. */
  roomBytes: number;
};

/**
 * Longer than any billing month and always moving, so the free tier holds whichever day of the
 * month the bill starts on. A calendar month would allow two full pools inside one bill.
 */
export const USAGE_WINDOW_MS = 31 * 24 * 60 * 60_000;
/** Covers the longest a room can live, plus its last credential. */
export const ROOM_WINDOW_MS = 50 * 60 * 60_000;
export const MEASURE_EVERY_MS = 30_000;
/**
 * How long traffic can go on after it should have been stopped. Measured against Cloudflare:
 * usage takes 2 to 2.5 minutes to show up, and a revoked connection carried data, and was counted,
 * for 4 more. A TURN allocation can last 10 minutes between refreshes, so this allows for that.
 */
const REACTION_MINUTES = 15;
const SETTLE_MS = REACTION_MINUTES * 60_000;
/** Measuring may fail this long before the relay closes. */
export const BLIND_LIMIT_MS = 10 * 60_000;
const RETRY_WHILE_IDLE_MS = 5 * 60_000;
/** Outside requests one run may make; Workers allow 50 on the free plan. */
const REVOKES_PER_RUN = 40;
const MORE_WORK_MS = 1_000;

export type GuardVerdict = "open" | "pool" | "blocked" | "unmeasured";

export class RelayGuard {
  constructor(
    private readonly store: GuardStore,
    private readonly meter: RelayMeter,
    private readonly limits: GuardLimits,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether `tag` may use the relay now. Measures first if nothing has been measured yet. */
  async check(tag: string): Promise<{ verdict: GuardVerdict; usedBytes: number }> {
    let state = await this.load();
    if (state.usedBytes === null) state = (await this.measure()).state;
    const verdict = this.verdict(state);
    const usedBytes = state.usedBytes ?? 0;
    if (verdict !== "open") return { verdict, usedBytes };
    const until = (await this.store.blocked()).get(tag);
    return { verdict: until !== undefined && until > this.now() ? "blocked" : "open", usedBytes };
  }

  /**
   * Starts watching a credential. Must finish before a client sees it. False means the relay
   * closed in the meantime, and the credential must not be handed out.
   */
  async watch(credential: LiveCredential): Promise<boolean> {
    await this.store.addCredential(credential);
    return (await this.check(credential.tag)).verdict === "open";
  }

  /** One round of measuring and enforcing. Returns when to run again, or null when idle. */
  async run(): Promise<number | null> {
    const { state, usage } = await this.measure();
    const now = this.now();

    const blocked = new Map(await this.store.blocked());
    const ended = [...blocked].filter(([, until]) => until <= now).map(([tag]) => tag);
    if (ended.length > 0) await this.store.unblock(ended);
    for (const tag of ended) blocked.delete(tag);
    for (const [tag, bytes] of usage?.byTag ?? []) {
      if (bytes < this.limits.roomBytes || blocked.has(tag)) continue;
      blocked.set(tag, now + ROOM_WINDOW_MS);
      await this.store.block(tag, now + ROOM_WINDOW_MS);
    }

    const all = await this.store.credentials();
    const live = all.filter((c) => c.expiresAt > now);
    const gone = all.filter((c) => c.expiresAt <= now).map((c) => c.username);
    const closed = this.verdict(state) !== "open";
    const condemned = live.filter((c) => closed || blocked.has(c.tag));
    const batch = condemned.slice(0, REVOKES_PER_RUN);
    const results = await Promise.allSettled(batch.map((c) => this.meter.revoke(c.username)));
    // One that could not be revoked stays on the list and is tried again next time.
    const revoked = batch.filter((_, i) => results[i]?.status === "fulfilled");
    gone.push(...revoked.map((c) => c.username));
    if (gone.length > 0) await this.store.removeCredentials(gone);

    const settleUntil = live.length > 0 ? now + SETTLE_MS : state.settleUntil;
    await this.store.save({ ...state, settleUntil });

    if (condemned.length > batch.length) return now + MORE_WORK_MS;
    if (live.length > revoked.length || now < settleUntil) return now + MEASURE_EVERY_MS;
    if (state.failingSince !== null) return now + RETRY_WHILE_IDLE_MS;
    // The window keeps moving, so a full pool frees up as old days drop out of it.
    if (closed) return now + RETRY_WHILE_IDLE_MS;
    return null;
  }

  private verdict(state: GuardState): Exclude<GuardVerdict, "blocked"> {
    if (state.usedBytes === null) return "unmeasured";
    if (state.failingSince !== null && this.now() - state.failingSince >= BLIND_LIMIT_MS)
      return "unmeasured";
    return state.projectedBytes >= this.limits.poolBytes ? "pool" : "open";
  }

  private async measure(): Promise<{ state: GuardState; usage: RelayUsage | null }> {
    let usage: RelayUsage | null = null;
    try {
      usage = await this.meter.measure(this.now());
    } catch {
      // Counted below: a short outage is tolerated, a long one closes the relay.
    }
    const before = await this.load();
    const state: GuardState = usage
      ? {
          ...before,
          usedBytes: usage.totalBytes,
          projectedBytes: usage.totalBytes + usage.peakMinuteBytes * REACTION_MINUTES,
          failingSince: null,
        }
      : { ...before, failingSince: before.failingSince ?? this.now() };
    await this.store.save(state);
    return { state, usage };
  }

  private async load(): Promise<GuardState> {
    return (
      (await this.store.load()) ?? {
        usedBytes: null,
        projectedBytes: 0,
        failingSince: null,
        settleUntil: 0,
      }
    );
  }
}

/** The TURN username in a set of ICE servers, if there is one. */
export const turnUsername = (ice: readonly IceServer[]): string | null =>
  ice.find((s) => s.username)?.username ?? null;

/** Rooms per measurement. Sorted by usage, so the ones over a limit are always included. */
const MAX_ROOMS = 1_000;

const USAGE_QUERY = `query ($account: string!, $month: Time!, $recent: Time!, $last: Time!, $now: Time!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      total: callsTurnUsageAdaptiveGroups(
        limit: 1
        filter: { datetime_geq: $month, datetime_leq: $now }
      ) { sum { egressBytes } }
      busiest: callsTurnUsageAdaptiveGroups(
        limit: 1
        filter: { datetime_geq: $last, datetime_leq: $now }
        orderBy: [sum_egressBytes_DESC]
      ) { dimensions { datetimeMinute } sum { egressBytes } }
      rooms: callsTurnUsageAdaptiveGroups(
        limit: ${MAX_ROOMS}
        filter: { datetime_geq: $recent, datetime_leq: $now }
        orderBy: [sum_egressBytes_DESC]
      ) { dimensions { customIdentifier } sum { egressBytes } }
    }
  }
}`;

/** Reads usage from Cloudflare's analytics and revokes Cloudflare TURN credentials. */
export function cloudflareRelayMeter(options: {
  accountId: string;
  /** Needs only "Account Analytics: Read". */
  analyticsToken: string;
  keyId: string;
  keyToken: string;
  fetch?: typeof fetch;
}): RelayMeter {
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const time = (ms: number) => new Date(ms).toISOString();
  return {
    async measure(now) {
      const res = await doFetch("https://api.cloudflare.com/client/v4/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.analyticsToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: USAGE_QUERY,
          variables: {
            account: options.accountId,
            month: time(now - USAGE_WINDOW_MS),
            recent: time(now - ROOM_WINDOW_MS),
            last: time(now - SETTLE_MS),
            now: time(now),
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`relay usage failed: HTTP ${res.status}`);
      return parseUsage(await res.json());
    },
    async revoke(username) {
      const res = await doFetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(options.keyId)}/credentials/${encodeURIComponent(username)}/revoke`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${options.keyToken}` },
          signal: AbortSignal.timeout(15_000),
        },
      );
      // 404: already expired or revoked.
      if (!res.ok && res.status !== 404) throw new Error(`revoke failed: HTTP ${res.status}`);
    },
  };
}

type Json = Record<string, unknown>;
const object = (v: unknown): Json => {
  if (typeof v !== "object" || v === null) throw new Error("unexpected relay usage answer");
  return v as Json;
};
const list = (v: unknown): unknown[] => {
  if (!Array.isArray(v)) throw new Error("unexpected relay usage answer");
  return v;
};
const egress = (group: unknown): number => {
  const bytes = object(object(group).sum).egressBytes;
  if (typeof bytes !== "number" || !(bytes >= 0)) throw new Error("unexpected relay usage answer");
  return bytes;
};

/**
 * Strict on purpose. An error or a missing account must never read as "nothing used"; only a
 * well-formed answer with no rows means that.
 */
function parseUsage(body: unknown): RelayUsage {
  const { data, errors } = object(body);
  if (Array.isArray(errors) && errors.length > 0) throw new Error("relay usage query refused");
  const accounts = list(object(object(data).viewer).accounts);
  if (accounts.length !== 1) throw new Error("relay usage account not readable");
  const account = object(accounts[0]);
  const byTag = new Map<string, number>();
  for (const room of list(account.rooms)) {
    const tag = object(object(room).dimensions).customIdentifier;
    if (typeof tag === "string" && tag !== "") byTag.set(tag, egress(room));
  }
  const first = (groups: unknown) => list(groups).map(egress)[0] ?? 0;
  return { totalBytes: first(account.total), peakMinuteBytes: first(account.busiest), byTag };
}
