import { DurableObject } from "cloudflare:workers";
import type { RelayStatus } from "@twocan/protocol";
import {
  browserKey,
  DEFAULT_RELAY_POLICY,
  monthOf,
  type RelayLedger,
  relayStatus,
} from "@twocan/signal-core";
import type { Env } from "./env.ts";

/**
 * Global relay usage for the hosted service (`getByName("global")`, D-045, D-046). Keys carry
 * the month, so a new month starts from zero without a reset job; an alarm on the 2nd of each
 * month deletes the previous month's keys.
 */
export class RelayLedgerObject extends DurableObject<Env> implements RelayLedger {
  async status(browserToken: string, relayConfigured: boolean): Promise<RelayStatus> {
    const month = monthOf(Date.now());
    const [pool, used] = await Promise.all([
      this.ctx.storage.get<number>(`pool:${month}`),
      this.ctx.storage.get<number>(`b:${month}:${browserKey(browserToken)}`),
    ]);
    return relayStatus(DEFAULT_RELAY_POLICY, pool ?? 0, used ?? 0, relayConfigured);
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
    await this.scheduleCleanup();
  }

  async reconcilePool(bytes: number): Promise<void> {
    const key = `pool:${monthOf(Date.now())}`;
    const pool = (await this.ctx.storage.get<number>(key)) ?? 0;
    if (bytes > pool) await this.ctx.storage.put(key, bytes);
  }

  override async alarm(): Promise<void> {
    const current = monthOf(Date.now());
    for (const prefix of ["b:", "pool:"]) {
      const keys = await this.ctx.storage.list({ prefix });
      const old = [...keys.keys()].filter((k) => !k.startsWith(`${prefix}${current}`));
      for (let i = 0; i < old.length; i += 128)
        await this.ctx.storage.delete(old.slice(i, i + 128));
    }
    await this.scheduleCleanup(true);
  }

  private async scheduleCleanup(force = false): Promise<void> {
    if (!force && (await this.ctx.storage.getAlarm()) !== null) return;
    const now = new Date();
    await this.ctx.storage.setAlarm(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));
  }
}
