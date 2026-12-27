/**
 * Adapter interfaces. The engine has no DOM or React imports; browsers (and tests) provide
 * these.
 */

/** Two reliable, ordered channels to the peer, plus send-side backpressure for data. */
export interface PeerTransport {
  sendControl(message: Uint8Array): void;
  sendData(frame: Uint8Array): void;
  /** Bytes accepted by `sendData` but not yet handed to the network. */
  readonly dataBufferedAmount: number;
  /** Stop sending at this many buffered bytes. Defaults to `DATA_HIGH_WATER`. */
  readonly dataHighWater?: number | undefined;
  /** Changes when `onDataDrain` fires. */
  setDataLowWater?(bytes: number): void;
  /** Installs the engine's handlers. Called once. */
  connect(handlers: TransportHandlers): void;
  close(): void;
}

export type TransportHandlers = {
  onControl(message: Uint8Array): void;
  onData(frame: Uint8Array): void;
  /** `dataBufferedAmount` fell to the low-water mark. */
  onDataDrain(): void;
  /** The connection is gone. */
  onClose(): void;
};

/** Read access to one file on the sender's side. */
export interface FileSource {
  /** Reads `length` bytes at `offset`. Rejects if the file changed or vanished. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

export type SendFile = {
  /** Relative path with `/` separators, as shown to the receiver. */
  path: string;
  size: number;
  mime: string;
  lastModified: number;
  source: FileSource;
};

/** Where one received file is written. */
export interface FileSink {
  write(chunk: Uint8Array): Promise<void>;
  /** Makes the file visible at its final name. */
  commit(): Promise<void>;
  /** Discards everything written; leaves no partial file. */
  abort(): Promise<void>;
}

export type IncomingFile = {
  idx: number;
  /** Sanitized, de-duplicated path segments. */
  segments: readonly string[];
  size: number;
  mime: string;
  lastModified: number;
};

export interface SinkFactory {
  open(file: IncomingFile): Promise<FileSink>;
}

/** Monotonic milliseconds. Used for speed and ETA only, never for protocol decisions. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => performance.now() };
