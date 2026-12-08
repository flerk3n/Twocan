import type { Metrics } from "@twocan/signal-core";

/**
 * Process-local counters, exposed in Prometheus text format. Counter names are fixed strings
 * from signal-core, and report labels are enum values, so no identifier can leak into them.
 */
export class CounterMetrics implements Metrics {
  private readonly counters = new Map<string, number>();

  count(event: string, by = 1): void {
    this.add(`twocan_events_total{event="${event}"}`, by);
  }

  report(r: Parameters<Metrics["report"]>[0]): void {
    this.add(
      `twocan_transfers_total{outcome="${r.outcome}",role="${r.role}",connection="${r.connection}",tier="${r.tier}",code="${r.code ?? ""}"}`,
    );
    this.add(`twocan_transfer_size_band_total{band="${r.sizeBand}"}`);
    this.add(`twocan_transfer_speed_band_total{band="${r.speedBand}"}`);
    if (r.relayedBand > 0) this.add(`twocan_relayed_size_band_total{band="${r.relayedBand}"}`);
  }

  render(gauges: Record<string, number> = {}): string {
    const lines = ["# TYPE twocan_events_total counter", "# TYPE twocan_transfers_total counter"];
    for (const [k, v] of [...this.counters].sort()) lines.push(`${k} ${v}`);
    for (const [k, v] of Object.entries(gauges)) lines.push(`# TYPE ${k} gauge`, `${k} ${v}`);
    return `${lines.join("\n")}\n`;
  }

  private add(key: string, by = 1): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
  }
}
