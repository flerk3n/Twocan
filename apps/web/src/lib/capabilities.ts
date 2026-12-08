/**
 * Platform tier by feature detection, never by user-agent string (D-001, PRODUCT §3).
 *
 * `navigator.userAgentData` is a Chromium-engine API. It is absent in Firefox, Safari and every
 * iOS browser (all WebKit), which is how "Chromium only" is enforced without UA sniffing.
 */
export type Tier = "full" | "reduced" | "unsupported";

export type Capability =
  | "secureContext"
  | "chromiumEngine"
  | "webrtc"
  | "webCrypto"
  | "workers"
  | "webAssembly"
  | "opfs"
  | "saveFilePicker"
  | "directoryPicker";

export type Capabilities = {
  tier: Tier;
  has: Readonly<Record<Capability, boolean>>;
  /** Capabilities missing for the full tier. */
  missing: readonly Capability[];
};

/** The subset of `window` we inspect. Kept structural so tests can pass plain objects. */
export type CapabilityEnv = {
  isSecureContext?: boolean;
  RTCPeerConnection?: unknown;
  Worker?: unknown;
  WebAssembly?: unknown;
  showSaveFilePicker?: unknown;
  showDirectoryPicker?: unknown;
  crypto?: { subtle?: unknown };
  navigator?: {
    userAgentData?: unknown;
    storage?: { getDirectory?: unknown };
  };
};

const BASE: readonly Capability[] = [
  "secureContext",
  "chromiumEngine",
  "webrtc",
  "webCrypto",
  "workers",
  "webAssembly",
];
const REDUCED: readonly Capability[] = [...BASE, "opfs"];
const FULL: readonly Capability[] = [...BASE, "saveFilePicker", "directoryPicker"];

const isFn = (v: unknown): boolean => typeof v === "function";

export function detectCapabilities(env: CapabilityEnv): Capabilities {
  const has: Record<Capability, boolean> = {
    secureContext: env.isSecureContext === true,
    chromiumEngine: env.navigator?.userAgentData != null,
    webrtc: isFn(env.RTCPeerConnection),
    webCrypto: env.crypto?.subtle != null,
    workers: isFn(env.Worker),
    webAssembly: env.WebAssembly != null,
    opfs: isFn(env.navigator?.storage?.getDirectory),
    saveFilePicker: isFn(env.showSaveFilePicker),
    directoryPicker: isFn(env.showDirectoryPicker),
  };

  const all = (list: readonly Capability[]) => list.every((c) => has[c]);
  const tier: Tier = all(FULL) ? "full" : all(REDUCED) ? "reduced" : "unsupported";
  const missing = FULL.filter((c) => !has[c]);

  return { tier, has, missing };
}

let cached: Capabilities | undefined;

/** Capabilities of the current browser, computed once. */
export function browserCapabilities(): Capabilities {
  cached ??= detectCapabilities(globalThis as unknown as CapabilityEnv);
  return cached;
}
