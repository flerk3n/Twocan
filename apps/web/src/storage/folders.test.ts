import type { IncomingFile } from "@twocan/engine";
import { describe, expect, it } from "vitest";
import { freeNames, type PickedFile } from "./files.ts";
import { fromDataTransfer, fromInput, keepFoldersApart } from "./folders.ts";

const file = (name: string, path = "") =>
  Object.defineProperty(new File(["x"], name), "webkitRelativePath", { value: path });
const paths = (files: readonly PickedFile[]) => files.map((f) => f.path);
const picked = (path: string): PickedFile => ({ file: file("x"), path });

type Tree = { [name: string]: Tree | "file" | "locked" };

/** A dropped folder, answering a few entries at a time as browsers do. */
function folder(name: string, tree: Tree): FileSystemDirectoryEntry {
  const entries = Object.entries(tree).map(([child, what]) =>
    typeof what === "object"
      ? folder(child, what)
      : {
          name: child,
          isDirectory: false,
          file: (ok: (f: File) => void, no: (e: Error) => void) =>
            what === "file" ? ok(file(child)) : no(new Error("locked")),
        },
  );
  return {
    name,
    isDirectory: true,
    createReader: () => {
      const left = [...entries];
      return { readEntries: (ok: (e: unknown[]) => void) => ok(left.splice(0, 2)) };
    },
  } as unknown as FileSystemDirectoryEntry;
}

const drop = (...items: (File | FileSystemDirectoryEntry)[]) =>
  fromDataTransfer({
    items: items.map((i) => ({
      kind: "file",
      webkitGetAsEntry: () => (i instanceof File ? { isDirectory: false } : i),
      getAsFile: () => (i instanceof File ? i : null),
    })),
  } as unknown as DataTransfer);

describe("picking folders", () => {
  it("keeps the paths a folder dialog gives, in a natural order, without system files", () => {
    const got = fromInput([
      file("10.jpg", "Trip/10.jpg"),
      file("2.jpg", "Trip/2.jpg"),
      file(".DS_Store", "Trip/day 1/.DS_Store"),
      file("a.jpg", "Trip/day 1/a.jpg"),
    ]);
    expect(paths(got.files)).toEqual(["Trip/2.jpg", "Trip/10.jpg", "Trip/day 1/a.jpg"]);
  });

  it("leaves chosen files alone", () => {
    expect(paths(fromInput([file("b"), file("a"), file("Thumbs.db")]).files)).toEqual([
      "b",
      "a",
      "Thumbs.db",
    ]);
  });

  it("reads dropped folders to the bottom, next to loose files", async () => {
    const { hasFolders, picked } = drop(
      file("loose.txt"),
      folder("Work", { "1": "file", "2": "file", "3": "file", sub: { deep: { x: "file" } } }),
    );
    expect(hasFolders).toBe(true);
    const got = await picked;
    expect(paths(got.files)).toEqual([
      "loose.txt",
      "Work/1",
      "Work/2",
      "Work/3",
      "Work/sub/deep/x",
    ]);
    expect(got).toMatchObject({ emptyFolders: 0, unreadable: 0 });
  });

  it("says what it had to leave out", async () => {
    const got = await drop(folder("a", { ok: "file", no: "locked" }), folder("b", { c: {} }))
      .picked;
    expect(paths(got.files)).toEqual(["a/ok"]);
    expect(got).toMatchObject({ emptyFolders: 1, unreadable: 1 });
  });

  it("keeps two folders of the same name apart", () => {
    const added = [picked("Photos/a"), picked("Photos/b"), picked("loose")];
    expect(paths(keepFoldersApart(added, [picked("photos/a")]))).toEqual([
      "Photos (1)/a",
      "Photos (1)/b",
      "loose",
    ]);
    expect(keepFoldersApart(added, [picked("Photos")])).toEqual(added);
  });
});

describe("saving next to what is already there", () => {
  const incoming = (...all: string[]) =>
    all.map((p, idx) => ({ idx, segments: p.split("/") }) as unknown as IncomingFile);

  it("renames only what is in the way, ignoring case and accents' encoding", () => {
    const names = freeNames(incoming("Trip/a", "Trip/b", "new.txt", "caf\u00e9.txt"), [
      "trip",
      "cafe\u0301.txt",
      "other",
    ]);
    expect([...names]).toEqual([
      ["Trip", "Trip (1)"],
      ["caf\u00e9.txt", "caf\u00e9 (1).txt"],
    ]);
  });

  it("does not pick a name that another file of the batch has", () => {
    const names = freeNames(incoming("a.txt", "a (1).txt"), ["a.txt", "a (2).txt"]);
    expect([...names]).toEqual([["a.txt", "a (3).txt"]]);
  });
});
