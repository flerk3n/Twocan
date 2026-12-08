import { describe, expect, it } from "vitest";
import { type CapabilityEnv, detectCapabilities } from "./capabilities.ts";

const fn = () => {};

const desktopChrome: CapabilityEnv = {
  isSecureContext: true,
  RTCPeerConnection: fn,
  Worker: fn,
  WebAssembly: {},
  showSaveFilePicker: fn,
  showDirectoryPicker: fn,
  crypto: { subtle: {} },
  navigator: { userAgentData: {}, storage: { getDirectory: fn } },
};

describe("detectCapabilities", () => {
  it("gives desktop Chromium the full tier", () => {
    const caps = detectCapabilities(desktopChrome);
    expect(caps.tier).toBe("full");
    expect(caps.missing).toEqual([]);
  });

  it("gives Android Chrome (no pickers, has OPFS) the reduced tier", () => {
    const { showSaveFilePicker: _s, showDirectoryPicker: _d, ...android } = desktopChrome;
    const caps = detectCapabilities(android);
    expect(caps.tier).toBe("reduced");
    expect(caps.missing).toEqual(["saveFilePicker", "directoryPicker"]);
  });

  it("rejects Firefox and Safari: OPFS and WebRTC but no Chromium engine", () => {
    const { showSaveFilePicker: _s, showDirectoryPicker: _d, ...rest } = desktopChrome;
    const firefox = { ...rest, navigator: { storage: { getDirectory: fn } } };
    expect(detectCapabilities(firefox).tier).toBe("unsupported");
  });

  it("rejects insecure contexts", () => {
    expect(detectCapabilities({ ...desktopChrome, isSecureContext: false }).tier).toBe(
      "unsupported",
    );
  });

  it("rejects browsers without WebRTC", () => {
    const { RTCPeerConnection: _r, ...noRtc } = desktopChrome;
    expect(detectCapabilities(noRtc).tier).toBe("unsupported");
  });
});
