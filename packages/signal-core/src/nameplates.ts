import { MAX_NAMEPLATE } from "@twocan/protocol";

/**
 * Short numbers for spoken codes (D-022). Always hands out the smallest free number, so codes
 * stay short ("7-otter-crisp-lamp"). A nameplate is held while its room waits for a receiver
 * and released once the receiver is confirmed or the room closes.
 */
export class NameplateAllocator {
  private readonly byNumber = new Map<number, string>();
  /** Free numbers below `next`, kept sorted ascending. */
  private free: number[] = [];
  private next = 1;

  constructor(private readonly max = MAX_NAMEPLATE) {}

  /** Returns a nameplate for `roomId`, or `null` when all are in use. */
  allocate(roomId: string): number | null {
    let n: number | undefined = this.free.shift();
    if (n === undefined) {
      if (this.next > this.max) return null;
      n = this.next++;
    }
    this.byNumber.set(n, roomId);
    return n;
  }

  /** Frees a nameplate, only if it still belongs to `roomId`. */
  release(n: number, roomId: string): void {
    if (this.byNumber.get(n) !== roomId) return;
    this.byNumber.delete(n);
    if (n === this.next - 1) {
      this.next--;
      // Trim trailing free numbers so `next` stays as low as possible.
      while (this.free.length > 0 && this.free.at(-1) === this.next - 1) {
        this.free.pop();
        this.next--;
      }
      return;
    }
    const i = sortedIndex(this.free, n);
    this.free.splice(i, 0, n);
  }

  lookup(n: number): string | undefined {
    return this.byNumber.get(n);
  }

  get size(): number {
    return this.byNumber.size;
  }

  /** For persistence in a single-object store. */
  toJSON(): [number, string][] {
    return [...this.byNumber];
  }

  static fromJSON(entries: [number, string][], max = MAX_NAMEPLATE): NameplateAllocator {
    const a = new NameplateAllocator(max);
    const used = new Map(entries);
    for (const [n, roomId] of used) a.byNumber.set(n, roomId);
    a.next = Math.max(0, ...used.keys()) + 1;
    for (let n = 1; n < a.next; n++) if (!used.has(n)) a.free.push(n);
    return a;
  }
}

function sortedIndex(sorted: number[], n: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] as number) < n) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
