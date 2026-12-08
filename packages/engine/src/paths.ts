import { nextAvailableName, sanitizePath } from "@twocan/crypto";

/**
 * Turns the sender's paths into safe, unique receiver paths (RCV-6, SEL-4).
 * Comparison is case-insensitive because macOS and Windows folders usually are. A file never
 * takes the name of a folder in the batch, and a folder never takes the name of a file.
 */
export class PathPlanner {
  private readonly files = new Set<string>();
  private readonly folders = new Set<string>();

  plan(rawPath: string): string[] {
    const segments = sanitizePath(rawPath);
    const name = segments.pop() as string;
    const folders = this.claimFolders(segments);
    const prefix = folders.length > 0 ? `${folders.join("/")}/` : "";
    const taken = (candidate: string) => {
      const key = (prefix + candidate).toLowerCase();
      return this.files.has(key) || this.folders.has(key);
    };
    const unique = nextAvailableName(name, taken);
    this.files.add((prefix + unique).toLowerCase());
    return [...folders, unique];
  }

  /** Folder segments, renamed where a file already uses the name at that level. */
  private claimFolders(segments: string[]): string[] {
    const out: string[] = [];
    for (const segment of segments) {
      const prefix = out.length > 0 ? `${out.join("/")}/` : "";
      let name = segment;
      if (this.files.has((prefix + name).toLowerCase())) {
        name = nextAvailableName(name, (c) => this.files.has((prefix + c).toLowerCase()));
      }
      out.push(name);
      this.folders.add(out.join("/").toLowerCase());
    }
    return out;
  }
}
