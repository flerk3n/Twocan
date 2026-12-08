import type { MessageCipher } from "@twocan/crypto";
import {
  type ControlMessage,
  controlMessageSchema,
  MAX_CONTROL_MESSAGE_BYTES,
  TwocanError,
} from "@twocan/protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Sealed JSON control messages. Outgoing messages are encrypted in call order; incoming ones
 * are decrypted, size-checked and schema-validated before the handler sees them.
 */
export class ControlChannel {
  private sendChain: Promise<void> = Promise.resolve();
  private recvChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly cipher: MessageCipher,
    private readonly write: (sealed: Uint8Array) => void,
  ) {}

  send(message: ControlMessage): Promise<void> {
    const bytes = encoder.encode(JSON.stringify(message));
    if (bytes.length > MAX_CONTROL_MESSAGE_BYTES) {
      return Promise.reject(new TwocanError("E_INTERNAL", "control message too large"));
    }
    const sealed = this.cipher.seal(bytes);
    const run = this.sendChain.then(async () => this.write(await sealed));
    this.sendChain = run.catch(() => {});
    return run;
  }

  /** Feeds one sealed message from the transport. Rejects with `E_INTEGRITY` on any problem. */
  receive(
    sealed: Uint8Array,
    handle: (message: ControlMessage) => void | Promise<void>,
  ): Promise<void> {
    const run = this.recvChain.then(async () => {
      let message: ControlMessage;
      try {
        const plain = await this.cipher.open(sealed);
        if (plain.length > MAX_CONTROL_MESSAGE_BYTES) throw new Error("control message too large");
        message = controlMessageSchema.parse(JSON.parse(decoder.decode(plain)));
      } catch (cause) {
        throw new TwocanError("E_INTEGRITY", "invalid control message", { cause });
      }
      await handle(message);
    });
    this.recvChain = run.catch(() => {});
    return run;
  }
}
