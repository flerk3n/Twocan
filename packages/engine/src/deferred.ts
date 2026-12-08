export type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
  settled: boolean;
};

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (r: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Rejections are observed through `promise`; avoid unhandled-rejection noise when nobody waits.
  promise.catch(() => {});
  const d: Deferred<T> = {
    promise,
    settled: false,
    resolve(v) {
      if (d.settled) return;
      d.settled = true;
      resolve(v);
    },
    reject(r) {
      if (d.settled) return;
      d.settled = true;
      reject(r);
    },
  };
  return d;
}

/** One waiter that is woken by an event; re-armed after each wake. No timers. */
export class Signal {
  private waiter?: Deferred<void>;

  wait(): Promise<void> {
    this.waiter ??= deferred();
    return this.waiter.promise;
  }

  notify(): void {
    const w = this.waiter;
    this.waiter = undefined;
    w?.resolve();
  }

  fail(reason: unknown): void {
    const w = this.waiter;
    this.waiter = undefined;
    w?.reject(reason);
  }
}
