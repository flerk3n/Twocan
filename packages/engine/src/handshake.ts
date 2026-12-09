import {
  CPACE_AD,
  CpaceError,
  channelId,
  confirmationTag,
  cpaceStart,
  deriveSessionSecrets,
  MessageCipher,
  type Role,
  type SessionSecrets,
  verifyConfirmation,
} from "@twocan/crypto";
import { fromBase64Url, TwocanError } from "@twocan/protocol";
import { deferred } from "./deferred.ts";

/**
 * The pairing handshake over the signal server (docs/ARCHITECTURE.md §5):
 *
 *   receiver:  CPace message, tagged with how it joined (link or code)
 *   sender:    CPace message, using the password for that mode
 *   receiver:  confirm tag (receiver goes first, D-023)
 *   sender:    verifies; on mismatch the caller rejects the receiver (`bad-key`)
 *   sender:    confirm tag
 *   receiver:  verifies
 *
 * After that, both sides may exchange sealed messages (SDP and ICE) under the `sig` keys.
 * Payloads are opaque bytes to the signal server.
 */

const KIND_CPACE = 1;
const KIND_CONFIRM = 2;
const KIND_SEALED = 3;
const MODE_LINK = 0;
const MODE_CODE = 1;

/** The signal server's opaque relay between the two browsers. */
export interface SignalLink {
  send(payload: Uint8Array): void;
  /** Installs the handler for payloads from the peer. Called once. */
  onPayload(handler: (payload: Uint8Array) => void): void;
}

export type JoinMode = "link" | "code";

export type HandshakeInput = {
  role: Role;
  /**
   * Receiver: the password for the way it joined. Sender: both passwords; the receiver's first
   * message says which one to use (D-086). A sender without a code password refuses code mode.
   */
  password: { mode: JoinMode; value: Uint8Array } | { link: Uint8Array; code?: Uint8Array };
  /** Room id (base64url), as given by the signal server. */
  roomId: string;
  /** Session id (base64url) from `joined` / `peer-joined`. */
  sid: string;
  link: SignalLink;
};

export type HandshakeResult = {
  secrets: SessionSecrets;
  /** Sealed signaling for SDP and ICE, in this role's directions. */
  signaling: SealedSignaling;
};

const frame = (kind: number, body: Uint8Array) => {
  const out = new Uint8Array(1 + body.length);
  out[0] = kind;
  out.set(body, 1);
  return out;
};

/**
 * Runs the handshake. Rejects with `E_BAD_CODE` when the passwords differ (on the sender side
 * this is when the caller must send `reject {reason: "bad-key"}`), or `E_INTEGRITY` on
 * malformed or out-of-order messages.
 */
export function runHandshake(input: HandshakeInput): Promise<HandshakeResult> {
  const { role, link } = input;
  const peerRole: Role = role === "sender" ? "receiver" : "sender";
  const ci = channelId(fromBase64Url(input.roomId));
  const sid = fromBase64Url(input.sid);
  const start = (prs: Uint8Array) =>
    cpaceStart({
      role: role === "sender" ? "initiator" : "responder",
      prs,
      ci,
      sid,
      ad: CPACE_AD[role],
      peerAd: CPACE_AD[peerRole],
    });
  // The receiver can start at once; the sender waits to learn the receiver's mode.
  let cpace: ReturnType<typeof cpaceStart> | undefined =
    "mode" in input.password ? start(input.password.value) : undefined;

  const result = deferred<HandshakeResult>();
  let secrets: SessionSecrets | undefined;
  let deriving: Promise<SessionSecrets> | undefined;
  let peerConfirmed = false;
  let signaling: SealedSignaling | undefined;
  /** Sealed messages that arrive before this side has finished confirming. */
  const early: Uint8Array[] = [];
  let chain: Promise<void> = Promise.resolve();

  const fail = (code: "E_BAD_CODE" | "E_INTEGRITY", message: string, cause?: unknown) =>
    result.reject(new TwocanError(code, message, { cause }));

  const finish = () => {
    if (!secrets || !peerConfirmed || result.settled) return;
    signaling = new SealedSignaling(secrets, role, link);
    for (const m of early.splice(0)) signaling.deliver(m);
    result.resolve({ secrets, signaling });
  };

  const handle = async (payload: Uint8Array) => {
    if (result.settled && !signaling) return;
    const kind = payload[0];
    const body = payload.subarray(1);
    switch (kind) {
      case KIND_CPACE: {
        if (deriving) return fail("E_INTEGRITY", "second CPace message");
        let peerMessage = body;
        if (role === "sender") {
          const passwords = input.password as { link: Uint8Array; code?: Uint8Array };
          const mode = body[0];
          const prs =
            mode === MODE_LINK ? passwords.link : mode === MODE_CODE ? passwords.code : undefined;
          if (!prs) return fail("E_BAD_CODE", "unsupported join mode");
          cpace = start(prs);
          peerMessage = body.subarray(1);
          link.send(frame(KIND_CPACE, cpace.message));
        }
        try {
          deriving = deriveSessionSecrets(
            (cpace as NonNullable<typeof cpace>).finish(peerMessage),
            ci,
            sid,
          );
          secrets = await deriving;
        } catch (cause) {
          // An invalid point means a broken or hostile peer, which looks the same as a wrong code.
          return fail(
            cause instanceof CpaceError ? "E_BAD_CODE" : "E_INTEGRITY",
            "CPace failed",
            cause,
          );
        }
        // The receiver proves it derived the keys first; the sender only after checking that.
        if (role === "receiver")
          link.send(frame(KIND_CONFIRM, confirmationTag(secrets, "receiver")));
        return;
      }
      case KIND_CONFIRM: {
        if (!secrets || peerConfirmed) return fail("E_INTEGRITY", "unexpected confirmation");
        if (!verifyConfirmation(secrets, peerRole, body))
          return fail("E_BAD_CODE", "key confirmation failed");
        peerConfirmed = true;
        if (role === "sender") link.send(frame(KIND_CONFIRM, confirmationTag(secrets, "sender")));
        finish();
        return;
      }
      case KIND_SEALED:
        if (signaling) signaling.deliver(body);
        else if (secrets && early.length < 64) early.push(body);
        else fail("E_INTEGRITY", "sealed message before keys");
        return;
      default:
        fail("E_INTEGRITY", "unknown signal payload");
    }
  };

  link.onPayload((payload) => {
    chain = chain
      .then(() => handle(payload))
      .catch((e) => fail("E_INTEGRITY", "handshake error", e));
  });
  if (role === "receiver" && cpace && "mode" in input.password) {
    const mode = input.password.mode === "link" ? MODE_LINK : MODE_CODE;
    link.send(frame(KIND_CPACE, new Uint8Array([mode, ...cpace.message])));
  }
  return result.promise;
}

/**
 * Sealed JSON messages over the signal relay (D-011): SDP offers and answers, ICE candidates and
 * restarts. Sealing authenticates the DTLS fingerprints inside the SDP, so the signal server
 * cannot place itself between the peers.
 */
export class SealedSignaling {
  private readonly cipher: MessageCipher;
  private handler?: (message: unknown) => void;
  private readonly backlog: unknown[] = [];
  private failure?: (error: TwocanError) => void;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    secrets: SessionSecrets,
    role: Role,
    private readonly link: SignalLink,
  ) {
    const send = role === "sender" ? secrets.sig.s2r : secrets.sig.r2s;
    const recv = role === "sender" ? secrets.sig.r2s : secrets.sig.s2r;
    this.cipher = new MessageCipher(send, recv, "sig");
  }

  async send(message: unknown): Promise<void> {
    const sealed = await this.cipher.seal(new TextEncoder().encode(JSON.stringify(message)));
    this.link.send(frame(KIND_SEALED, sealed));
  }

  /** Receives decrypted messages. Messages that arrived earlier are delivered first. */
  onMessage(handler: (message: unknown) => void, onError?: (error: TwocanError) => void): void {
    this.handler = handler;
    this.failure = onError;
    for (const m of this.backlog.splice(0)) handler(m);
  }

  /** @internal Called by the handshake with each sealed payload body. */
  deliver(body: Uint8Array): void {
    this.chain = this.chain
      .then(async () => {
        const plain = await this.cipher.open(body);
        const message: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(plain),
        );
        if (this.handler) this.handler(message);
        else if (this.backlog.length < 256) this.backlog.push(message);
      })
      .catch((cause) =>
        this.failure?.(new TwocanError("E_INTEGRITY", "invalid sealed signal", { cause })),
      );
  }
}
