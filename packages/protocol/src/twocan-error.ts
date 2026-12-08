import type { ErrorCode } from "./errors.ts";

/** An error the user may see. `code` selects the copy shown in the UI. */
export class TwocanError extends Error {
  override readonly name = "TwocanError";

  constructor(
    readonly code: ErrorCode,
    message: string = code,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}
