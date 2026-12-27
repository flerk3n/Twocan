import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from "three";

/**
 * A toco toucan built from code: no model file to download. It faces +X. Joints are plain groups,
 * so a pose is just a handful of rotations (see `applyPose`).
 */

export const INK = "#14181f";
const BIB = "#fdfaf0";
const PAPAYA = "#ff6a13";
const MANGO = "#ffc233";
const COBALT = "#2559e6";

type RGB = readonly [number, number, number];
const rgb = (hex: string): RGB => {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
};
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const paint = () => new MeshStandardMaterial({ vertexColors: true, roughness: 0.62 });
const plain = (color: string, roughness = 0.6) => new MeshStandardMaterial({ color, roughness });

/** Closed skin around a line of rings, like a lathe whose axis can bend. */
function sweep(
  rings: number,
  around: number,
  ring: (t: number) => { at: Vector3; up: number; down: number; side: number },
  color: (t: number, angle: number, p: Vector3) => RGB,
): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = ring(t);
    for (let j = 0; j <= around; j++) {
      const a = (j / around) * Math.PI * 2;
      const s = Math.sin(a);
      p.set(r.at.x, r.at.y + s * (s > 0 ? r.up : r.down), r.at.z + Math.cos(a) * r.side);
      pos.push(p.x, p.y, p.z);
      col.push(...color(t, a, p));
    }
  }
  const w = around + 1;
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < around; j++) {
      const a = i * w + j;
      idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
    }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const BEAK_LENGTH = 1.42;
/** The bill's centre line: nearly straight, then a drop at the tip. */
const beakLine = (t: number) =>
  new Vector3(t * BEAK_LENGTH, 0.05 * Math.sin(t * Math.PI) - 0.34 * t ** 2.6, 0);
const taper = (t: number) => Math.max(0, 1 - t ** 3.2) ** 0.62;

function upperBill(): BufferGeometry {
  const [ink, papaya, mango] = [rgb(INK), rgb(PAPAYA), rgb(MANGO)];
  return sweep(
    56,
    36,
    (t) => ({ at: beakLine(t), up: 0.27 * taper(t), down: 0.035, side: 0.155 * taper(t) }),
    (t, a) => {
      if (t < 0.045) return ink;
      // The black oval at the tip, larger along the ridge.
      const tip = 0.8 + 0.09 * (1 - Math.abs(Math.sin(a)));
      if (t > tip) return ink;
      const ridge = Math.max(0, Math.sin(a));
      return mix(papaya, mango, smooth(0.35, 0.95, ridge) * (1 - 0.35 * t));
    },
  );
}

function lowerBill(): BufferGeometry {
  const [ink, papaya, deep] = [rgb(INK), rgb(PAPAYA), rgb("#e8430a")];
  return sweep(
    48,
    30,
    (t) => {
      const at = beakLine(t * 0.95);
      at.y -= 0.03;
      return { at, up: 0.012, down: 0.17 * taper(t), side: 0.135 * taper(t) };
    },
    (t, a) => (t < 0.05 || t > 0.86 ? ink : mix(papaya, deep, smooth(0.1, 1, -Math.sin(a)))),
  );
}

function body(): BufferGeometry {
  const [ink, sheen, bib, red] = [rgb(INK), rgb("#24304a"), rgb(BIB), rgb("#e4361f")];
  return sweep(
    200,
    72,
    (t) => {
      const x = -1.15 + t * 2.0;
      const r = 0.62 * Math.sin(Math.PI * clamp01(t) ** 0.78) ** 0.72;
      return {
        at: new Vector3(x, 0.1 * t * t, 0),
        up: r * 0.92,
        down: r,
        side: r * 0.9,
      };
    },
    (t, a, p) => {
      const under = -Math.sin(a);
      // White breast with a thin red hem, then black.
      const edge = 0.62 + 0.2 * (1 - smooth(-0.3, 0.9, under));
      const back = mix(ink, sheen, smooth(0.1, 0.6, p.y) * 0.8);
      const vent = smooth(0.24, 0.225, t) * smooth(0.3, 0.36, under);
      const hem = smooth(edge, edge + 0.018, t);
      const breast = smooth(edge + 0.034, edge + 0.052, t);
      return mix(mix(mix(back, red, vent), red, hem), bib, breast);
    },
  );
}

function head(): BufferGeometry {
  const [ink, bib] = [rgb(INK), rgb(BIB)];
  const g = new SphereGeometry(0.46, 160, 128);
  const pos = g.getAttribute("position");
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    // White throat that wraps up the cheeks, black cap and nape.
    const line = -0.1 + 0.34 * x + 0.16 * Math.abs(z);
    const throat = smooth(line + 0.006, line - 0.006, y) * smooth(-0.166, -0.154, x);
    col.set(mix(ink, bib, throat), i * 3);
  }
  g.setAttribute("color", new BufferAttribute(col, 3));
  return g;
}

/** Half a wing as a curved sheet; `tips` scallops the trailing edge into feathers. */
function wingSheet(length: number, root: number, end: number, tips: number): BufferGeometry {
  const [nu, nv] = [90, 10];
  const [ink, sheen] = [rgb(INK), rgb("#2b3a5c")];
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= nu; i++) {
    const u = i / nu;
    const chord = root + (end - root) * u ** 1.4;
    // Rounded feather ends with narrow gaps between them.
    const gap = (1 - Math.abs(Math.sin(u * Math.PI * tips))) ** 3;
    const notch = tips > 0 ? 0.24 * gap * (0.25 + u) : 0;
    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      const lead = 0.32 * root * (1 - 0.55 * u * u);
      const x = lead - v * chord * (1 - notch) - 0.22 * u * u;
      const y = 0.09 * Math.sin(v * Math.PI * 0.8) + 0.05 * Math.sin(u * Math.PI);
      pos.push(x, y, u * length);
      col.push(...mix(sheen, ink, smooth(0.15, 0.6, v)));
    }
  }
  const w = nv + 1;
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      const a = i * w + j;
      idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
    }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function ellipsoid(color: string, x: number, y: number, z: number, rough = 0.6): Mesh {
  const m = new Mesh(new SphereGeometry(1, 40, 28), plain(color, rough));
  m.scale.set(x, y, z);
  return m;
}

type Wing = { shoulder: Group; elbow: Group; folded: Mesh; side: 1 | -1 };

export type ToucanPose = {
  /** 0 sitting upright on a branch, 1 stretched out in flight. */
  flight: number;
  /** Wing beat in radians, positive is up. */
  beat: number;
  /** Bend at the wrist, positive is up. Lags behind the beat. */
  curl: number;
  headPitch: number;
  headYaw: number;
  /** How far the bill is open, 0 to 1. */
  gape: number;
  /** 0 eyes open, 1 shut. */
  blink: number;
};

export class Toucan {
  readonly root = new Group();
  /** Follows the bill; whatever is carried hangs from here. */
  readonly grip = new Group();
  private readonly trunk = new Group();
  private readonly neck = new Group();
  private readonly jaw = new Group();
  private readonly tail = new Group();
  private readonly feet = new Group();
  private readonly lids: Mesh[] = [];
  private readonly wings: Wing[] = [];

  constructor() {
    this.root.add(this.trunk, this.feet);
    this.trunk.add(new Mesh(body(), paint()), this.neck, this.tail);

    this.neck.position.set(0.72, 0.3, 0);
    const skull = new Group();
    skull.position.set(0.12, 0.2, 0);
    this.neck.add(skull);
    skull.add(new Mesh(head(), paint()));

    const bill = new Group();
    bill.position.set(0.34, 0.02, 0);
    bill.add(
      new Mesh(upperBill(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.34 })),
    );
    this.jaw.add(
      new Mesh(lowerBill(), new MeshStandardMaterial({ vertexColors: true, roughness: 0.38 })),
    );
    bill.add(this.jaw, this.grip);
    this.grip.position.copy(beakLine(0.74));
    this.grip.position.y -= 0.02;
    skull.add(bill);

    for (const side of [1, -1] as const) {
      const eye = new Group();
      eye.position.set(0.15, 0.1, side * 0.405);
      eye.rotation.y = side * -0.36;
      const patch = ellipsoid(PAPAYA, 0.155, 0.15, 0.04);
      const ring = ellipsoid(COBALT, 0.098, 0.098, 0.05);
      ring.position.z = side * 0.016;
      const iris = ellipsoid(INK, 0.066, 0.066, 0.05, 0.12);
      iris.position.z = side * 0.034;
      const glint = ellipsoid("#ffffff", 0.018, 0.018, 0.012, 0.1);
      glint.position.set(0.022, 0.03, side * 0.08);
      const lid = ellipsoid(PAPAYA, 0.1, 0.1, 0.07);
      lid.position.z = side * 0.034;
      this.lids.push(lid);
      eye.add(patch, ring, iris, glint, lid);
      skull.add(eye);

      const shoulder = new Group();
      shoulder.position.set(0.32, 0.26, side * 0.4);
      const elbow = new Group();
      // Lines the outer panel up with the end of the inner one.
      elbow.position.set(-0.4, 0, 0.88);
      const skin = new MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.7,
        side: DoubleSide,
      });
      const span = new Group();
      // Mirrored for the far wing.
      span.scale.z = side;
      span.add(new Mesh(wingSheet(0.96, 1.16, 1.12, 0), skin), elbow);
      elbow.add(new Mesh(wingSheet(1.5, 1.12, 0.36, 5), skin));
      shoulder.add(span);
      const folded = ellipsoid("#1a2130", 0.86, 0.36, 0.14, 0.7);
      folded.position.set(-0.24, 0.06, side * 0.47);
      folded.rotation.set(0, side * 0.12, 0.16);
      this.trunk.add(shoulder, folded);
      this.wings.push({ shoulder, elbow, folded, side });

      const foot = new Group();
      foot.position.set(0.02, 0, side * 0.2);
      for (const toe of [-0.09, 0.02, 0.12]) {
        const t = ellipsoid("#7f95ab", 0.17, 0.05, 0.045, 0.8);
        t.position.set(0.06, 0, toe * side);
        t.rotation.y = -toe * 2 * side;
        foot.add(t);
      }
      const leg = ellipsoid("#7f95ab", 0.05, 0.2, 0.05, 0.8);
      leg.position.set(-0.04, 0.15, 0);
      foot.add(leg);
      this.feet.add(foot);
    }

    this.tail.position.set(-0.98, 0.06, 0);
    for (const [i, spread] of [-0.13, 0, 0.13].entries()) {
      const feather = ellipsoid(i === 1 ? "#1a2130" : INK, 0.62, 0.035, 0.13, 0.7);
      feather.position.set(-0.5, i === 1 ? 0.02 : 0, spread * 1.6);
      feather.rotation.y = spread;
      this.tail.add(feather);
    }
  }

  applyPose(p: ToucanPose): void {
    const f = p.flight;
    // Sitting, the body leans back and the head stays level; flying, everything lines up.
    this.trunk.rotation.z = (1 - f) * 0.86 + f * 0.06;
    this.trunk.position.y = (1 - f) * 0.78;
    this.neck.rotation.z = -(1 - f) * 0.86 - f * 0.08 + p.headPitch;
    this.neck.rotation.y = p.headYaw;
    this.neck.position.y = 0.3 - f * 0.14;
    this.jaw.rotation.z = -0.36 * p.gape;
    this.tail.rotation.z = (1 - f) * 0.34 + f * -0.05;
    this.feet.scale.setScalar(Math.max(0.001, 1 - f));
    for (const lid of this.lids) {
      lid.visible = p.blink > 0.02;
      lid.scale.y = Math.max(0.001, 0.1 * p.blink);
    }
    const open = smooth(0.12, 0.55, f);
    for (const w of this.wings) {
      w.folded.visible = open < 0.98;
      w.folded.scale.set(
        0.86 * (1 - 0.6 * open),
        0.36 * (1 - open) + 0.001,
        0.14 * (1 - open) + 0.001,
      );
      w.shoulder.visible = open > 0.02;
      w.shoulder.scale.setScalar(Math.max(0.001, open));
      w.shoulder.rotation.x = -w.side * p.beat;
      w.elbow.rotation.x = -p.curl;
    }
  }
}
