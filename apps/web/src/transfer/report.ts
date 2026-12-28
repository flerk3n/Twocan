import type { Phase, TransferSnapshot } from "@twocan/engine";
import {
  type ConnectionType,
  DURATION_BAND_EDGES,
  FILES_BAND_EDGES,
  RELAY_UNIT_BYTES,
  type Report,
  SIZE_BAND_EDGES,
  SPEED_BAND_EDGES,
  toBand,
} from "@twocan/protocol";

/** Builds the anonymous, banded outcome report. */
export function buildReport(args: {
  role: "sender" | "receiver";
  phase: Phase;
  snapshot: TransferSnapshot;
  connection: ConnectionType;
  /** File bytes that went through the relay; a transfer can change paths on the way. */
  relayedBytes: number;
  tier: "full" | "reduced";
  durationMs: number;
}): Report {
  const { snapshot: s, connection, relayedBytes } = args;
  const outcome =
    args.phase.kind === "completed"
      ? "completed"
      : args.phase.kind === "declined"
        ? "declined"
        : args.phase.kind === "cancelled"
          ? "cancelled"
          : "failed";
  const speed = args.durationMs > 0 ? (s.doneBytes * 1000) / args.durationMs : 0;
  return {
    outcome,
    ...(args.phase.kind === "failed" ? { code: args.phase.code } : {}),
    role: args.role,
    connection,
    tier: args.tier,
    sizeBand: toBand(s.selectedBytes, SIZE_BAND_EDGES),
    speedBand: toBand(speed, SPEED_BAND_EDGES),
    durationBand: toBand(args.durationMs, DURATION_BAND_EDGES),
    filesBand: toBand(s.filesDone + s.filesFailed, FILES_BAND_EDGES),
    relayedBand: relayedBytes > 0 ? toBand(relayedBytes, SIZE_BAND_EDGES) : 0,
    relayedUnits: Math.min(100_000, Math.ceil(relayedBytes / RELAY_UNIT_BYTES)),
  };
}
