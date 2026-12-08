import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { bytesToBigIntLE, utf8 } from "./bytes.ts";
import { CpaceError, calculateGenerator, cpaceStart, generatorString } from "./cpace.ts";

const hex = (b: Uint8Array) => bytesToHex(b);
const h = (s: string) => hexToBytes(s.replace(/\s+/g, ""));

/** draft-irtf-cfrg-cpace-21, Appendix B.3 (ristretto255, SHA-512). */
const V = {
  prs: utf8("Password"),
  ci: h("0b415f696e69746961746f720b425f726573706f6e646572"),
  sid: h("7e4b4791d6a8ef019b936c79fb7f2c57"),
  generatorString: `11435061636552697374726574746f3235350850617373776f726464
    00000000000000000000000000000000000000000000000000000000
    00000000000000000000000000000000000000000000000000000000
    00000000000000000000000000000000000000000000000000000000
    00000000000000000000000000000000180b415f696e69746961746f
    720b425f726573706f6e646572107e4b4791d6a8ef019b936c79fb7f
    2c57`,
  g: "222b6b195fe84b1652badb6f6a3ae3d24341e7306967f0b8115b40d5698c7e56",
  ya: "da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08",
  Ya: "d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157",
  yb: "d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d",
  Yb: "3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258",
  transcript: `20d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0e
    ec482b915703414461203ea7e0b19560d7c0b0f5734f63b955286dfa
    8232b5ebe63324e2d9e7433f725803414462`,
  isk: `b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dc
    ae7b35cd2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c
    3fa2068af7900447`,
};

const scalar = (s: string) => bytesToBigIntLE(h(s));

function vectorPair() {
  const base = { prs: V.prs, ci: V.ci, sid: V.sid };
  const a = cpaceStart({
    ...base,
    role: "initiator",
    ad: utf8("ADa"),
    peerAd: utf8("ADb"),
    scalarForTesting: scalar(V.ya),
  });
  const b = cpaceStart({
    ...base,
    role: "responder",
    ad: utf8("ADb"),
    peerAd: utf8("ADa"),
    scalarForTesting: scalar(V.yb),
  });
  return { a, b };
}

describe("CPace test vectors (draft-21 B.3)", () => {
  it("builds the generator string", () => {
    expect(hex(generatorString(V.prs, V.ci, V.sid))).toBe(V.generatorString.replace(/\s+/g, ""));
  });

  it("derives the generator", () => {
    expect(hex(calculateGenerator(V.prs, V.ci, V.sid).toBytes())).toBe(V.g);
  });

  it("produces both public messages", () => {
    const { a, b } = vectorPair();
    expect(hex(a.message)).toBe(`20${V.Ya}03414461`);
    expect(hex(b.message)).toBe(`20${V.Yb}03414462`);
  });

  it("derives the same transcript and ISK on both sides", () => {
    const { a, b } = vectorPair();
    const ra = a.finish(b.message);
    const rb = b.finish(a.message);
    expect(hex(ra.transcript)).toBe(V.transcript.replace(/\s+/g, ""));
    expect(hex(ra.isk)).toBe(V.isk.replace(/\s+/g, ""));
    expect(rb.isk).toEqual(ra.isk);
    expect(rb.transcript).toEqual(ra.transcript);
  });
});

describe("CPace behavior", () => {
  const run = (prsA: Uint8Array, prsB: Uint8Array) => {
    const base = { ci: utf8("room"), sid: new Uint8Array(16).fill(9) };
    const a = cpaceStart({
      ...base,
      prs: prsA,
      role: "initiator",
      ad: utf8("sender"),
      peerAd: utf8("receiver"),
    });
    const b = cpaceStart({
      ...base,
      prs: prsB,
      role: "responder",
      ad: utf8("receiver"),
      peerAd: utf8("sender"),
    });
    return { a: a.finish(b.message), b: b.finish(a.message) };
  };

  it("agrees on a key with fresh random scalars", () => {
    const { a, b } = run(utf8("otter-crisp-lamp"), utf8("otter-crisp-lamp"));
    expect(a.isk).toEqual(b.isk);
    expect(a.isk).toHaveLength(64);
  });

  it("derives different keys for different passwords", () => {
    const { a, b } = run(utf8("otter-crisp-lamp"), utf8("otter-crisp-lump"));
    expect(a.isk).not.toEqual(b.isk);
  });

  it("rejects the identity point, invalid encodings and malformed messages", () => {
    const session = () =>
      cpaceStart({
        prs: V.prs,
        ci: V.ci,
        sid: V.sid,
        role: "initiator",
        ad: utf8("ADa"),
        peerAd: utf8("ADb"),
      });
    const withY = (y: Uint8Array) => new Uint8Array([32, ...y, 3, ...utf8("ADb")]);
    expect(() => session().finish(withY(new Uint8Array(32)))).toThrow(CpaceError);
    expect(() => session().finish(withY(new Uint8Array(32).fill(0xff)))).toThrow(CpaceError);
    expect(() => session().finish(new Uint8Array([5, 1, 2]))).toThrow(CpaceError);
    expect(() =>
      session().finish(new Uint8Array([31, ...new Uint8Array(31), 3, ...utf8("ADb")])),
    ).toThrow(CpaceError);
  });

  it("rejects a peer that claims the wrong role", () => {
    const { a } = vectorPair();
    const fake = cpaceStart({
      prs: V.prs,
      ci: V.ci,
      sid: V.sid,
      role: "responder",
      ad: utf8("ADa"),
      peerAd: utf8("ADa"),
    });
    expect(() => a.finish(fake.message)).toThrow(/associated data/);
  });

  it("can only finish once", () => {
    const { a, b } = vectorPair();
    a.finish(b.message);
    expect(() => a.finish(b.message)).toThrow(/already/);
  });
});
