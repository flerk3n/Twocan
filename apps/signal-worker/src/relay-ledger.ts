import { DurableObject } from "cloudflare:workers";
import type { RelayStatus } from "@twocan/protocol";
import {
  browserKey,
  cloudflareRelayMeter,
  DEFAULT_RELAY_POLICY,
  type GuardState,
  type GuardStore,
  guardedStatus,
  type LiveCredential,
  monthOf,
  RelayGuard,
  type RelayLedger,
  relayStatus,
} from "@twocan/signal-core";
import type { Env } from "./env.ts";

/** Storage accepts at most this many keys per delete. */
const DELETE_BATCH = 128;
/** After an unexpected failure, the guard tries again this soon. */
const RETRY_MS = 30_000;
const CLEANUP_KEY = "cleanup-at";

/**
 * Global relay usage for the hosted service (`getByName("global")`).
 *
 * With analytics access it also runs the `RelayGuard`: the alarm measures real usage every
 * 30 seconds while credentials are live and revokes them at the limits. Usage keys carry the
 * month, so a new month starts from zero; the same alarm deletes old months on the 2nd.
 */
export class RelayLedgerObject extends DurableObject<Env> implements RelayLedger {
  private readonly guard: RelayGuard | null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { ACCOUNT_ID, ANALYTICS_API_TOKEN, TURN_KEY_ID, TURN_KEY_API_TOKEN } = env;
    this.guard =
      ACCOUNT_ID && ANALYTICS_API_TOKEN && TURN_KEY_ID && TURN_KEY_API_TOKEN
        ? new RelayGuard(
            guardStore(ctx.storage),
            cloudflareRelayMeter({
              accountId: ACCOUNT_ID,
              analyticsToken: ANALYTICS_API_TOKEN,
              keyId: TURN_KEY_ID,
              keyToken: TURN_KEY_API_TOKEN,
            }),
            DEFAULT_RELAY_POLICY,
          )
        : null;
  }

  async status(browserToken: string, relayConfigured: boolean, tag: string): Promise<RelayStatus> {
    const month = monthOf(Date.now());
    const [pool, used] = await Promise.all([
      this.ctx.storage.get<number>(`pool:${month}`),
      this.ctx.storage.get<number>(`b:${month}:${browserKey(browserToken)}`),
    ]);
    // Measured usage replaces what clients reported: they can report too little or too much.
    if (this.guard && relayConfigured) {
      const measured = await this.guard.check(tag);
      // Keeps retrying a relay that is closed, so it opens again without a redeploy.
      if (measured.verdict !== "open") await this.wakeBy(Date.now() + RETRY_MS);
      return guardedStatus(DEFAULT_RELAY_POLICY, measured, used ?? 0, relayConfigured);
    }
    return relayStatus(DEFAULT_RELAY_POLICY, pool ?? 0, used ?? 0, relayConfigured);
  }

  async watch(credential: LiveCredential): Promise<boolean> {
    if (!this.guard) return true;
    // The alarm first: a credential must never be live with nothing watching it.
    await this.wakeBy(Date.now() + RETRY_MS);
    return this.guard.watch(credential);
  }

  async record(browserToken: string, allowanceBytes: number, poolBytes: number): Promise<void> {
    const month = monthOf(Date.now());
    const poolKey = `pool:${month}`;
    const browser = `b:${month}:${browserKey(browserToken)}`;
    const [pool, used] = await Promise.all([
      this.ctx.storage.get<number>(poolKey),
      this.ctx.storage.get<number>(browser),
    ]);
    const writes: Record<string, number> = {};
    if (poolBytes > 0) writes[poolKey] = (pool ?? 0) + poolBytes;
    if (allowanceBytes > 0) writes[browser] = (used ?? 0) + allowanceBytes;
    if (Object.keys(writes).length > 0) await this.ctx.storage.put(writes);
    await this.wakeBy(await this.cleanupAt());
  }

  override async alarm(): Promise<void> {
    let next: number | null = null;
    try {
      next = this.guard ? await this.guard.run() : null;
    } catch {
      // Cloudflare gives up on an alarm that keeps failing, and the guard must not stop.
      next = Date.now() + RETRY_MS;
    }
    if (next !== null) await this.wakeBy(next);
    if (Date.now() >= (await this.cleanupAt())) {
      await this.deleteOldMonths();
      await this.ctx.storage.delete(CLEANUP_KEY);
    }
    await this.wakeBy(await this.cleanupAt());
  }

  private async deleteOldMonths(): Promise<void> {
    const current = monthOf(Date.now());
    for (const prefix of ["b:", "pool:"]) {
      const keys = await this.ctx.storage.list({ prefix });
      const old = [...keys.keys()].filter((k) => !k.startsWith(`${prefix}${current}`));
      await deleteAll(this.ctx.storage, old);
    }
  }

  /** The 2nd of next month, remembered so that other alarms do not push it back. */
  private async cleanupAt(): Promise<number> {
    const saved = await this.ctx.storage.get<number>(CLEANUP_KEY);
    if (saved !== undefined) return saved;
    const now = new Date();
    const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2);
    await this.ctx.storage.put(CLEANUP_KEY, at);
    return at;
  }

  /** An object has one alarm, so it is only ever moved earlier. */
  private async wakeBy(at: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }
}

async function deleteAll(storage: DurableObjectStorage, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += DELETE_BATCH)
    await storage.delete(keys.slice(i, i + DELETE_BATCH));
}

function guardStore(storage: DurableObjectStorage): GuardStore {
  const strip = <T>(m: Map<string, T>, prefix: string) =>
    new Map([...m].map(([k, v]) => [k.slice(prefix.length), v]));
  return {
    load: () => storage.get<GuardState>("guard"),
    save: (state) => storage.put("guard", state),
    credentials: async () => [...(await storage.list<LiveCredential>({ prefix: "c:" })).values()],
    addCredential: (c) => storage.put(`c:${c.username}`, c),
    removeCredentials: (names) =>
      deleteAll(
        storage,
        names.map((n) => `c:${n}`),
      ),
    blocked: async () => strip(await storage.list<number>({ prefix: "x:" }), "x:"),
    block: (tag, until) => storage.put(`x:${tag}`, until),
    unblock: (tags) =>
      deleteAll(
        storage,
        tags.map((t) => `x:${t}`),
      ),
  };
}
