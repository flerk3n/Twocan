import { describe, expect, it } from "vitest";
import { type CapabilityEnv, detectCapabilities } from "./capabilities.ts";

const fn = () => {};

const desktopChrome: CapabilityEnv = {
  isSecureContext: true,
  RTCPeerConnection: fn,
  Worker: fn,
  showSaveFilePicker: fn,
  showDirectoryPicker: fn,
  crypto: { subtle: {} },
  navigator: { storage: { getDirectory: fn } },
};

const { showSaveFilePicker: _s, showDirectoryPicker: _d, ...noPickers } = desktopChrome;

describe("detectCapabilities", () => {
  it("gives desktop Chromium the full tier", () => {
    const caps = detectCapabilities(desktopChrome);
    expect(caps.tier).toBe("full");
    expect(caps.missing).toEqual([]);
  });

  it("gives Firefox, Safari, Android and iPhone the reduced (staged) tier", () => {
    const caps = detectCapabilities(noPickers);
    expect(caps.tier).toBe("reduced");
    expect(caps.missing).toEqual(["saveFilePicker", "directoryPicker"]);
    expect(caps.isBrave).toBe(false);
  });

  it("recognizes default Brave, which hides the save pickers", () => {
    const caps = detectCapabilities({
      ...noPickers,
      navigator: { brave: {}, storage: { getDirectory: fn } },
    });
    expect(caps.tier).toBe("reduced");
    expect(caps.isBrave).toBe(true);
  });

  it("rejects browsers without browser storage", () => {
    const caps = detectCapabilities({ ...noPickers, navigator: {} });
    expect(caps.tier).toBe("unsupported");
    expect(caps.missing).toEqual(["opfs"]);
  });

  it("rejects insecure contexts", () => {
    expect(detectCapabilities({ ...desktopChrome, isSecureContext: false }).tier).toBe(
      "unsupported",
    );
  });

  it("rejects browsers without WebRTC", () => {
    const { RTCPeerConnection: _r, ...noRtc } = desktopChrome;
    const caps = detectCapabilities(noRtc);
    expect(caps.tier).toBe("unsupported");
    expect(caps.missing).toEqual(["webrtc"]);
  });
});
