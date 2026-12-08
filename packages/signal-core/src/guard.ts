import {
  type ClientMessage,
  clientMessageSchema,
  type ErrorCode,
  MAX_SIGNAL_MESSAGE_BYTES,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
} from "@twocan/protocol";

export type GuardResult = { ok: true; message: ClientMessage } | { ok: false; code: ErrorCode };

/**
 * Validates one text frame from a client (docs/ARCHITECTURE.md §6): size, JSON, schema and
 * protocol version. Never echoes the input back.
 */
export function parseClientMessage(text: unknown): GuardResult {
  if (typeof text !== "string" || text.length > MAX_SIGNAL_MESSAGE_BYTES)
    return { ok: false, code: "E_INTERNAL" };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, code: "E_INTERNAL" };
  }
  const parsed = clientMessageSchema.safeParse(json);
  if (!parsed.success) return { ok: false, code: "E_INTERNAL" };
  const v = parsed.data.v;
  if (v < MIN_PROTOCOL_VERSION || v > PROTOCOL_VERSION)
    return { ok: false, code: "E_PROTOCOL_VERSION" };
  return { ok: true, message: parsed.data };
}
