import type { SignalLink } from "@twocan/engine";
import { fromBase64Url, toBase64Url } from "@twocan/protocol";
import type { SignalClient } from "../net/signal-client.ts";

/**
 * The engine's `SignalLink` over the signal WebSocket: payloads travel as base64url `signal`
 * messages the server forwards without reading.
 */
export class SignalLinkAdapter implements SignalLink {
  private handler?: (payload: Uint8Array) => void;
  private readonly early: Uint8Array[] = [];
  private disposed = false;

  constructor(private readonly client: SignalClient) {}

  send(payload: Uint8Array): void {
    if (!this.disposed) this.client.send({ t: "signal", payload: toBase64Url(payload) });
  }

  onPayload(handler: (payload: Uint8Array) => void): void {
    this.handler = handler;
    for (const p of this.early.splice(0)) handler(p);
  }

  /** Called by the controller for each `signal` message while this link is current. */
  deliver(payload: string): void {
    if (this.disposed) return;
    let bytes: Uint8Array;
    try {
      bytes = fromBase64Url(payload);
    } catch {
      return;
    }
    if (this.handler) this.handler(bytes);
    else if (this.early.length < 64) this.early.push(bytes);
  }

  dispose(): void {
    this.disposed = true;
    this.handler = undefined;
  }
}
