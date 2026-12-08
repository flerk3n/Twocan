import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/**
 * Streaming BLAKE3 per file (D-014). Pure JS from `@noble/hashes`, about 0.7 GB/s, far above
 * transport speed, so no WebAssembly is needed (D-066).
 */
export type FileHasher = {
  update(bytes: Uint8Array): void;
  /** Lowercase hex of the 32-byte digest. Ends the hasher. */
  digestHex(): string;
};

export function createFileHasher(): FileHasher {
  const h = blake3.create();
  return {
    update: (bytes) => {
      h.update(bytes);
    },
    digestHex: () => bytesToHex(h.digest()),
  };
}
