import { LANE_LOW_WATER, type LaneLink } from "@twocan/engine";
import type { IceServer } from "@twocan/protocol";

/** Longest a lane waits for its own network addresses before offering what it has. */
const GATHER_MS = 2500;
/** Longest from first signal to an open channel. */
const OPEN_MS = 20_000;
/** A lane that stays disconnected this long is given up; its frames move to the others. */
const DISCONNECTED_MS = 4000;

/**
 * One extra connection between the two browsers, carrying file data only. It is set up with a
 * single message each way (all candidates inside the SDP), so eight of them stay well within the
 * signal server's message limits.
 */
export class LaneConnection {
  readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;

  constructor(ice: IceServer[]) {
    this.pc = new RTCPeerConnection({ iceServers: ice as RTCIceServer[] });
    this.channel = this.pc.createDataChannel("lane", { negotiated: true, id: 0, ordered: true });
    this.channel.binaryType = "arraybuffer";
    this.channel.bufferedAmountLowThreshold = LANE_LOW_WATER;
  }

  async offer(): Promise<string> {
    await this.pc.setLocalDescription(await this.pc.createOffer());
    return this.gathered();
  }

  async answer(sdp: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: "offer", sdp });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    return this.gathered();
  }

  accept(sdp: string): Promise<void> {
    return this.pc.setRemoteDescription({ type: "answer", sdp });
  }

  /** Resolves once the channel is open; rejects if it closes, fails or takes too long. */
  opened(): Promise<LaneLink> {
    return new Promise((resolve, reject) => {
      const give = () => {
        this.close();
        reject(new Error("lane did not open"));
      };
      const timer = setTimeout(give, OPEN_MS);
      const open = () => {
        clearTimeout(timer);
        resolve(this.link());
      };
      if (this.channel.readyState === "open") return open();
      this.channel.addEventListener("open", open, { once: true });
      this.channel.addEventListener("close", give, { once: true });
      this.pc.addEventListener("connectionstatechange", () => {
        if (this.pc.connectionState === "failed") give();
      });
    });
  }

  close(): void {
    this.channel.close();
    this.pc.close();
  }

  private gathered(): Promise<string> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve(this.pc.localDescription?.sdp ?? "");
      };
      const timer = setTimeout(done, GATHER_MS);
      if (this.pc.iceGatheringState === "complete") return done();
      this.pc.addEventListener("icegatheringstatechange", () => {
        if (this.pc.iceGatheringState === "complete") done();
      });
    });
  }

  private link(): LaneLink {
    const { channel, pc } = this;
    return {
      get bufferedAmount() {
        return channel.bufferedAmount;
      },
      send: (m) => {
        if (channel.readyState === "open") channel.send(m as Uint8Array<ArrayBuffer>);
      },
      connect: (h) => {
        channel.onmessage = (e) => h.onMessage(new Uint8Array(e.data as ArrayBuffer));
        channel.onbufferedamountlow = () => h.onDrain();
        channel.onclose = () => h.onClose();
        let lost: ReturnType<typeof setTimeout> | undefined;
        pc.addEventListener("connectionstatechange", () => {
          clearTimeout(lost);
          if (pc.connectionState === "failed" || pc.connectionState === "closed") h.onClose();
          else if (pc.connectionState === "disconnected")
            lost = setTimeout(() => h.onClose(), DISCONNECTED_MS);
        });
      },
      close: () => this.close(),
    };
  }
}
