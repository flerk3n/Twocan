import { useEffect } from "react";

type WakeLockSentinel = { release(): Promise<void>; released: boolean };
type WakeLockApi = { request(type: "screen"): Promise<WakeLockSentinel> };

/**
 * While `active`: asks before the tab closes, and keeps the screen awake so the device does not
 * sleep mid-transfer (UX-3). The wake lock is re-taken when the tab becomes visible again.
 */
export function useTransferGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);

    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    let sentinel: WakeLockSentinel | undefined;
    let cancelled = false;
    const acquire = () => {
      if (!wakeLock || document.visibilityState !== "visible") return;
      wakeLock
        .request("screen")
        .then((s) => {
          if (cancelled) void s.release();
          else sentinel = s;
        })
        .catch(() => {});
    };
    const onVisible = () => {
      if (!sentinel || sentinel.released) acquire();
    };
    acquire();
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
}
