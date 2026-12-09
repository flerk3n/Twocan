import type { TransferSnapshot, TransferStore } from "@twocan/engine";
import { useSyncExternalStore } from "react";
import type { Observable } from "@/transfer/observable";

export function useObservable<T>(o: Observable<T>): T {
  return useSyncExternalStore(o.subscribe, o.get, o.get);
}

export function useTransferSnapshot(store: TransferStore): TransferSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
