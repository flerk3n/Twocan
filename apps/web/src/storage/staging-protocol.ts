/** Messages between the page and the staging worker. Shared, so neither side imports the other. */
export type StagingRequest = { id: number } & (
  | { op: "open"; session: string; name: string }
  | { op: "write"; handle: number; data: ArrayBuffer }
  | { op: "close"; handle: number }
  | { op: "abort"; handle: number }
);

export type StagingResponse =
  /** `open` answers with a handle, `close` with the CRC-32 of what was written. */
  | { id: number; ok: true; value?: number }
  | { id: number; ok: false; name: string; message: string };

/** Top-level OPFS folder for staged receives. */
export const STAGING_DIR = "twocan-staging";
