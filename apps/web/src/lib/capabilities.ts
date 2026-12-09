/**
 * What this browser can do, by feature detection, never by user-agent string.
 *
 * - `full`: saves straight to disk through the File System Access pickers (desktop Chrome, Edge,
 *   Opera, Arc, Vivaldi). No size limit beyond free disk space.
 * - `reduced`: keeps incoming files in the browser's private storage (OPFS) and hands them over
 *   as normal downloads (Firefox, Safari, Brave by default, Android, iPhone and iPad). Limited by
 *   the browser's storage quota.
 * - `unsupported`: cannot receive or send at all (no WebRTC, no OPFS, insecure page, very old).
 */
export type Tier = "full" | "reduced" | "unsupported";

export type Capability =
  | "secureContext"
  | "webrtc"
  | "webCrypto"
  | "workers"
  | "opfs"
  | "saveFilePicker"
  | "directoryPicker";

export type Capabilities = {
  tier: Tier;
  has: Readonly<Record<Capability, boolean>>;
  /** For `unsupported`: what is missing to work at all. Otherwise what is missing for `full`. */
  missing: readonly Capability[];
  /** Brave turns the save pickers off by default; it gets its own hint. */
  isBrave: boolean;
};

/** The subset of `window` we inspect. Kept structural so tests can pass plain objects. */
export type CapabilityEnv = {
  isSecureContext?: boolean;
  RTCPeerConnection?: unknown;
  Worker?: unknown;
  showSaveFilePicker?: unknown;
  showDirectoryPicker?: unknown;
  crypto?: { subtle?: unknown };
  navigator?: {
    brave?: unknown;
    storage?: { getDirectory?: unknown };
  };
};

const BASE: readonly Capability[] = ["secureContext", "webrtc", "webCrypto", "workers", "opfs"];
const FULL: readonly Capability[] = [...BASE, "saveFilePicker", "directoryPicker"];

const isFn = (v: unknown): boolean => typeof v === "function";

export function detectCapabilities(env: CapabilityEnv): Capabilities {
  const has: Record<Capability, boolean> = {
    secureContext: env.isSecureContext === true,
    webrtc: isFn(env.RTCPeerConnection),
    webCrypto: env.crypto?.subtle != null,
    workers: isFn(env.Worker),
    opfs: isFn(env.navigator?.storage?.getDirectory),
    saveFilePicker: isFn(env.showSaveFilePicker),
    directoryPicker: isFn(env.showDirectoryPicker),
  };

  const lacking = (list: readonly Capability[]) => list.filter((c) => !has[c]);
  const tier: Tier =
    lacking(FULL).length === 0 ? "full" : lacking(BASE).length === 0 ? "reduced" : "unsupported";
  const missing = tier === "unsupported" ? lacking(BASE) : lacking(FULL);

  return { tier, has, missing, isBrave: env.navigator?.brave != null };
}

let cached: Capabilities | undefined;

/** Capabilities of the current browser, computed once. */
export function browserCapabilities(): Capabilities {
  cached ??= detectCapabilities(globalThis as unknown as CapabilityEnv);
  return cached;
}
