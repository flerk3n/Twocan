import { ristretto255, ristretto255_hasher } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToBigIntLE, concat, lvCat, lvSplit, utf8 } from "./bytes.ts";
import { randomBytes } from "./random.ts";

/**
 * CPace on ristretto255 with SHA-512, as specified in draft-irtf-cfrg-cpace-21 (D-010, D-055).
 * Checked against the draft's Appendix B.3 test vectors in cpace.test.ts.
 *
 * Roles: the sender is the initiator (A), the receiver the responder (B). The exchange is
 * one message each way; order does not matter because the transcript uses the A, B order.
 */

const Point = ristretto255.Point;
type RistrettoPoint = InstanceType<typeof Point>;

const DSI = utf8("CPaceRistretto255");
const DSI_ISK = utf8("CPaceRistretto255_ISK");
/** SHA-512 input block size in bytes. */
const S_IN_BYTES = 128;
const POINT_BYTES = 32;

export type CpaceRole = "initiator" | "responder";

export class CpaceError extends Error {
  override readonly name = "CpaceError";
}

/** CPace `generator_string`. Exported for test vectors only. */
export function generatorString(prs: Uint8Array, ci: Uint8Array, sid: Uint8Array): Uint8Array {
  const prependedLen = (x: Uint8Array) => lvCat(x).length;
  const zpad = Math.max(0, S_IN_BYTES - 1 - prependedLen(prs) - prependedLen(DSI));
  return lvCat(DSI, prs, new Uint8Array(zpad), ci, sid);
}

/** CPace `calculate_generator`: hash then RFC 9496 element derivation. */
export function calculateGenerator(
  prs: Uint8Array,
  ci: Uint8Array,
  sid: Uint8Array,
): RistrettoPoint {
  if (!ristretto255_hasher.deriveToCurve)
    throw new CpaceError("ristretto255 element derivation unavailable");
  return ristretto255_hasher.deriveToCurve(sha512(generatorString(prs, ci, sid)));
}

function sampleScalar(): bigint {
  const n = Point.Fn.ORDER;
  for (;;) {
    const s = bytesToBigIntLE(randomBytes(64)) % n;
    if (s !== 0n) return s;
  }
}

/** CPace `scalar_mult_vfy`: decode, multiply, and refuse the identity. */
function scalarMultVfy(scalar: bigint, encoded: Uint8Array): Uint8Array {
  let point: RistrettoPoint;
  try {
    point = Point.fromBytes(encoded);
  } catch (cause) {
    throw new CpaceError("peer point is not a valid ristretto255 encoding", { cause });
  }
  const k = point.multiply(scalar);
  if (k.is0()) throw new CpaceError("shared point is the identity");
  return k.toBytes();
}

export type CpaceInput = {
  role: CpaceRole;
  /** Password-related string: the link secret, or the UTF-8 code words. */
  prs: Uint8Array;
  /** Channel identifier, binding the run to a room. */
  ci: Uint8Array;
  /** Session id chosen by the signal server for this pairing. */
  sid: Uint8Array;
  /** This party's associated data. */
  ad: Uint8Array;
  /** The associated data the peer must have used. */
  peerAd: Uint8Array;
  /** Fixed scalar, for test vectors only. */
  scalarForTesting?: bigint;
};

export type CpaceResult = {
  /** Intermediate session key, 64 bytes. */
  isk: Uint8Array;
  /** `transcript_ir(Ya, ADa, Yb, ADb)`, for binding the key schedule. */
  transcript: Uint8Array;
};

export type CpaceSession = {
  /** Message to send to the peer: `lv_cat(Y, AD)`. */
  message: Uint8Array;
  /** Completes the exchange with the peer's message. Throws `CpaceError` on any invalid input. */
  finish(peerMessage: Uint8Array): CpaceResult;
};

export function cpaceStart(input: CpaceInput): CpaceSession {
  const g = calculateGenerator(input.prs, input.ci, input.sid);
  const y = input.scalarForTesting ?? sampleScalar();
  const ownY = g.multiply(y).toBytes();
  const message = lvCat(ownY, input.ad);
  let used = false;

  return {
    message,
    finish(peerMessage) {
      if (used) throw new CpaceError("CPace session already finished");
      used = true;

      let parts: Uint8Array[];
      try {
        parts = lvSplit(peerMessage);
      } catch (cause) {
        throw new CpaceError("malformed peer message", { cause });
      }
      const [peerY, peerAd] = parts;
      if (parts.length !== 2 || !peerY || !peerAd || peerY.length !== POINT_BYTES) {
        throw new CpaceError("malformed peer message");
      }
      if (!bytesEqual(peerAd, input.peerAd))
        throw new CpaceError("unexpected peer associated data");

      const k = scalarMultVfy(y, peerY);
      const transcript =
        input.role === "initiator"
          ? concat(lvCat(ownY, input.ad), lvCat(peerY, peerAd))
          : concat(lvCat(peerY, peerAd), lvCat(ownY, input.ad));
      const isk = sha512(concat(lvCat(DSI_ISK, input.sid, k), transcript));
      return { isk, transcript };
    },
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
