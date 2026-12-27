import type { PathStats } from "./path-stats.ts";

/**
 * How many connections to use for one transfer. Many networks and relays hold a single flow well
 * below what the line can do; several flows add up. On a local network one connection already
 * fills what the browser can handle, so more would only cost memory.
 */

/** Connections through a relay. Measured: 1, 4 and 8 gave 0.67, 2.5 and 4.4 MB/s. */
export const RELAY_LANES = 8;
/** Connections over a direct path across the internet. */
export const DIRECT_LANES = 4;
/** The most a peer may ask for, the first included. */
export const MAX_LANES = 16;
/** Not worth several connections below this many bytes. */
const MIN_BYTES = 4 * 1024 * 1024;
/** Round trips under this mean the devices are on the same network. */
const LOCAL_RTT_MS = 10;

export function planLanes(path: PathStats | null, totalBytes: number, override?: number): number {
  if (override !== undefined) return Math.min(MAX_LANES, Math.max(1, Math.trunc(override)));
  if (!path?.local || !path.remote || totalBytes < MIN_BYTES) return 1;
  if (path.local.kind === "relay" || path.remote.kind === "relay") return RELAY_LANES;
  const sameNetwork = path.local.kind === "host" && path.remote.kind === "host";
  if (sameNetwork || path.rttMs === null || path.rttMs < LOCAL_RTT_MS) return 1;
  return DIRECT_LANES;
}

/** `localStorage["twocan-lanes"] = "1"` compares speeds on a real network, and drives tests. */
export function laneOverride(): number | undefined {
  try {
    const v = Number(localStorage.getItem("twocan-lanes") ?? "");
    return Number.isInteger(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}
