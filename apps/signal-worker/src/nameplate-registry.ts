import { DurableObject } from "cloudflare:workers";
import { NameplateAllocator } from "@twocan/signal-core";
import type { Env } from "./env.ts";

/** A nameplate older than this is reclaimed even if its room never released it. */
const RECLAIM_AFTER_MS = 3 * 60 * 60_000;

type Stored = { entries: [number, string][]; issuedAt: [number, number][] };

/**
 * The one global registry of nameplates (`idFromName("global")`). Small and write-light: one
 * write when a room is created and one when it frees its nameplate. Called over RPC.
 */
export class NameplateRegistry extends DurableObject<Env> {
  private allocator = new NameplateAllocator();
  private issuedAt = new Map<number, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get<Stored>("nameplates");
      if (stored) {
        this.allocator = NameplateAllocator.fromJSON(stored.entries);
        this.issuedAt = new Map(stored.issuedAt);
      }
    });
  }

  async allocate(roomId: string): Promise<number | null> {
    this.reclaimStale();
    const n = this.allocator.allocate(roomId);
    if (n !== null) {
      this.issuedAt.set(n, Date.now());
      await this.save();
    }
    return n;
  }

  async release(n: number, roomId: string): Promise<void> {
    if (this.allocator.lookup(n) !== roomId) return;
    this.allocator.release(n, roomId);
    this.issuedAt.delete(n);
    await this.save();
  }

  async lookup(n: number): Promise<string | null> {
    return this.allocator.lookup(n) ?? null;
  }

  private reclaimStale(): void {
    const cutoff = Date.now() - RECLAIM_AFTER_MS;
    for (const [n, at] of this.issuedAt) {
      if (at >= cutoff) continue;
      const roomId = this.allocator.lookup(n);
      if (roomId) this.allocator.release(n, roomId);
      this.issuedAt.delete(n);
    }
  }

  private save(): Promise<void> {
    return this.ctx.storage.put<Stored>("nameplates", {
      entries: this.allocator.toJSON(),
      issuedAt: [...this.issuedAt],
    });
  }
}
