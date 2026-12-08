/**
 * Outcome reports carry bands, never exact values (docs/ARCHITECTURE.md §9).
 * A band is the index of the first edge greater than the value; the last band is open-ended.
 */
const MB = 1_000_000;
const GB = 1_000_000_000;

export const SIZE_BAND_EDGES = [10 * MB, 100 * MB, GB, 5 * GB, 20 * GB, 100 * GB] as const;
/** Bytes per second. */
export const SPEED_BAND_EDGES = [MB, 5 * MB, 10 * MB, 25 * MB, 50 * MB, 100 * MB] as const;
/** Milliseconds. */
export const DURATION_BAND_EDGES = [10_000, 60_000, 600_000, 3_600_000, 14_400_000] as const;
export const FILES_BAND_EDGES = [2, 11, 101, 1001, 10_001] as const;

export function toBand(value: number, edges: readonly number[]): number {
  const i = edges.findIndex((edge) => value < edge);
  return i === -1 ? edges.length : i;
}
