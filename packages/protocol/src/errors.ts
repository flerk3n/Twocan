/**
 * Every failure the user can see. Each code maps to copy in `apps/web/src/copy/errors.ts`.
 * See docs/ARCHITECTURE.md §10.
 */
export const ERROR_CODES = [
  "E_UNSUPPORTED_BROWSER",
  "E_SIGNAL_UNREACHABLE",
  "E_SIGNAL_LOST",
  "E_ROOM_NOT_FOUND",
  "E_ROOM_FULL",
  "E_ROOM_EXPIRED",
  "E_BAD_CODE",
  "E_TOO_MANY_ATTEMPTS",
  "E_RATE_LIMITED",
  "E_PROTOCOL_VERSION",
  "E_ICE_FAILED",
  "E_RELAY_DISABLED",
  "E_RELAY_QUOTA",
  "E_RELAY_TOO_LARGE",
  "E_PEER_LEFT",
  "E_DECLINED",
  "E_CANCELLED",
  "E_RESUME_TIMEOUT",
  "E_PERMISSION_DENIED",
  "E_DISK_FULL",
  "E_WRITE_FAILED",
  "E_SOURCE_CHANGED",
  "E_INTEGRITY",
  "E_QUOTA_TOO_SMALL",
  "E_INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}
