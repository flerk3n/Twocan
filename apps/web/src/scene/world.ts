import {
  CatmullRomCurve3,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/** Distance flown, from the sender's branch to the receiver's. */
export const TRIP = 64;
/** Where the server cloud floats along the way. */
export const SERVER_AT = 41;

/** Deterministic, so the landscape is the same on every visit. */
function randoms(seed: number) {
  let s = seed;
  return (min = 0, max = 1) => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return min + (s / 4294967296) * (max - min);
  };
}

function hills(color: (i: number) => string): Group {
  const r = randoms(11);
  const count = 84;
  const mesh = new InstancedMesh(
    new IcosahedronGeometry(1, 11),
    new MeshStandardMaterial({ roughness: 0.95 }),
    count,
  );
  const perHill = 7;
  const trees = new InstancedMesh(
    new IcosahedronGeometry(1, 2),
    new MeshStandardMaterial({ roughness: 0.9 }),
    count * perHill,
  );
  const m = new Matrix4();
  const q = new Quaternion();
  for (let i = 0; i < count; i++) {
    const row = i % 3;
    const x = -26 + (i / count) * (TRIP + 52) + r(-2, 2);
    const z = [-9, -20, -36][row] as number;
    const size = r(5, 8) * (1 + row * 0.55);
    const at = new Vector3(x, -8.2 + row * 0.6 + r(-0.6, 0.6), z + r(-2, 2));
    const radius = new Vector3(size, size * r(0.36, 0.56), size * 0.7);
    m.compose(at, q, radius);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, new Color(color(i)));
    // Round treetops standing in loose groves on the side that faces the viewer.
    const grove = r(-0.6, 0.6);
    for (let k = 0; k < perHill; k++) {
      const u = grove + r(-0.16, 0.16);
      const v = r(0.1, 0.62);
      const top = Math.sqrt(Math.max(0, 1 - u * u - v * v));
      const s = r(0.2, 0.42) * (1 + row * 0.5);
      m.compose(
        new Vector3(at.x + u * radius.x, at.y + top * radius.y + s * 0.5, at.z + v * radius.z),
        q,
        new Vector3(s, s * r(1, 1.5), s),
      );
      trees.setMatrixAt(i * perHill + k, m);
      trees.setColorAt(i * perHill + k, new Color(color(i + 1 + (k % 2) * 2)));
    }
  }
  const group = new Group();
  // The valley floor, for tall screens that see below the hills.
  const floor = new Mesh(
    new PlaneGeometry(TRIP + 160, 130),
    new MeshStandardMaterial({ color: color(1), roughness: 1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(TRIP / 2, -8.4, -34);
  group.add(mesh, trees, floor);
  return group;
}

function clouds(material: MeshStandardMaterial): InstancedMesh {
  const r = randoms(29);
  const groups = 24;
  const puffs = 7;
  // Heaped like a real cumulus: a big middle, smaller shoulders, a level base.
  const heap = [
    [0, 0.5, 1],
    [-0.85, 0.3, 0.72],
    [0.9, 0.34, 0.78],
    [-1.6, 0.06, 0.46],
    [1.7, 0.08, 0.5],
    [0.36, 0.92, 0.7],
    [-0.5, 0.78, 0.56],
  ] as const;
  const mesh = new InstancedMesh(new IcosahedronGeometry(1, 5), material, groups * puffs);
  const m = new Matrix4();
  const q = new Quaternion();
  for (let g = 0; g < groups; g++) {
    // Most drift far behind; a few pass close by for depth.
    const near = g % 8 === 5;
    // None over the first screen's headline.
    const x = 5 + (g / groups) * (TRIP + 14) + r(-2, 2);
    const y = near ? r(-3.6, -2.6) : r(-1.5, 5.6);
    const z = near ? r(1.6, 2.4) : r(-22, -8);
    const s = near ? r(0.45, 0.6) : r(0.8, 1.5);
    const flip = r() > 0.5 ? 1 : -1;
    const stretch = r(0.95, 1.35);
    for (const [i, [px, py, size]] of heap.entries()) {
      const k = size * s * r(0.88, 1.12);
      m.compose(
        new Vector3(x + flip * px * s * stretch, y + py * s, z + r(-0.35, 0.35) * s),
        q,
        new Vector3(k * 1.12, k * 0.86, k * 0.8),
      );
      mesh.setMatrixAt(g * puffs + i, m);
    }
  }
  return mesh;
}

function leafShape(): ShapeGeometry {
  const s = new Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.42, 0.28, 0.5, 1.0, 0, 1.75);
  s.bezierCurveTo(-0.5, 1.0, -0.42, 0.28, 0, 0);
  const g = new ShapeGeometry(s, 14);
  const pos = g.getAttribute("position");
  // Bent along its length and folded along the middle, so it catches light like a leaf.
  for (let i = 0; i < pos.count; i++) {
    const [x, y] = [pos.getX(i), pos.getY(i)];
    pos.setZ(i, -0.16 * y * y + 0.34 * Math.abs(x));
  }
  g.computeVertexNormals();
  return g;
}

/** A branch reaching in from the right, with big leaves. The perch is at the origin. */
export function branch(seed: number, leaves: { tint: string[] }): Group {
  const g = new Group();
  const bark = new MeshStandardMaterial({ color: "#6b4a3a", roughness: 0.9 });
  const curve = new CatmullRomCurve3([
    new Vector3(-2.1, 0.12, 0.1),
    new Vector3(-0.8, -0.14, 0),
    new Vector3(0.9, -0.17, 0),
    new Vector3(3.4, 0.2, -0.3),
    new Vector3(6.4, -0.2, -1.3),
    new Vector3(9.4, -1.1, -2.4),
  ]);
  const tube = new TubeGeometry(curve, 90, 0.17, 16);
  const pos = tube.getAttribute("position");
  const at = new Vector3();
  // Thicker towards the trunk.
  for (let i = 0; i < pos.count; i++) {
    const t = Math.floor(i / 17) / 90;
    curve.getPointAt(Math.min(1, t), at);
    const k = 0.35 + 2 * t;
    pos.setXYZ(
      i,
      at.x + (pos.getX(i) - at.x) * k,
      at.y + (pos.getY(i) - at.y) * k,
      at.z + (pos.getZ(i) - at.z) * k,
    );
  }
  tube.computeVertexNormals();
  g.add(new Mesh(tube, bark));
  const trunk = new Mesh(new CylinderGeometry(0.62, 1.05, 26, 28), bark);
  trunk.position.set(9.5, -5.6, -2.6);
  trunk.rotation.z = 0.05;
  g.add(trunk);

  const r = randoms(seed);
  const onBranch = 30;
  const crown = 60;
  const count = onBranch + crown;
  const mesh = new InstancedMesh(
    leafShape(),
    new MeshStandardMaterial({ roughness: 0.72, side: DoubleSide }),
    count,
  );
  const m = new Matrix4();
  const q = new Quaternion();
  const turn = new Quaternion();
  const axis = new Vector3();
  for (let i = 0; i < count; i++) {
    // Nothing right at the perch: the bird sits there.
    const t = i < 5 ? 0.015 + i * 0.012 : 0.42 + ((i - 5) / (onBranch - 5)) * 0.56;
    if (i < onBranch) curve.getPointAt(t, at);
    else {
      // The crown: leaves all around the top of the trunk.
      const a = r(0, Math.PI * 2);
      const reach = r(0.4, 2.7);
      at.set(9 + Math.cos(a) * reach * 1.25, 6.4 + Math.sin(a) * reach * 0.8, -2.4 + r(-1, 1.3));
    }
    q.setFromAxisAngle(
      axis.set(0, 0, 1),
      (i % 2 ? 1 : -1) * r(0.4, 1.5) + (i % 2 ? 0 : Math.PI * 0.06),
    );
    turn.setFromAxisAngle(axis.set(0, 1, 0), r(-0.9, 0.9));
    q.multiply(turn);
    if (i % 2 === 0 && i >= 5) {
      turn.setFromAxisAngle(axis.set(0, 0, 1), Math.PI);
      q.premultiply(turn);
    }
    const s = i < 5 ? r(0.35, 0.55) : i < onBranch ? r(0.7, 1.2) : r(1.2, 2.1);
    m.compose(at.clone(), q, new Vector3(s, s, s));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, new Color(leaves.tint[i % leaves.tint.length] as string));
  }
  g.add(mesh);
  return g;
}

/** The server nobody needs: a small rack asleep on its own cloud. */
function serverCloud(material: MeshStandardMaterial): { group: Group; lights: Mesh[] } {
  const group = new Group();
  const shell = new MeshStandardMaterial({ color: "#9aa7bd", roughness: 0.75 });
  const face = new MeshStandardMaterial({ color: "#4b5870", roughness: 0.6 });
  const lights: Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const unit = new Mesh(new RoundedBoxGeometry(1.7, 0.5, 1, 4, 0.08), shell);
    unit.position.y = 0.55 + i * 0.54;
    const panel = new Mesh(new RoundedBoxGeometry(1.46, 0.3, 0.06, 3, 0.03), face);
    panel.position.set(0, unit.position.y, 0.5);
    group.add(unit, panel);
    for (let j = 0; j < 3; j++) {
      const led = new Mesh(
        new SphereGeometry(0.045, 12, 10),
        new MeshBasicMaterial({ color: j === 0 ? "#ffc233" : "#c4cfdf" }),
      );
      led.position.set(-0.56 + j * 0.16, unit.position.y, 0.54);
      if (j === 0) lights.push(led);
      group.add(led);
    }
  }
  for (const [x, y, s] of [
    [-1.3, -0.1, 0.62],
    [-0.5, 0, 0.86],
    [0.5, -0.02, 0.92],
    [1.35, -0.12, 0.6],
    [0, -0.2, 0.9],
  ] as const) {
    const puff = new Mesh(new IcosahedronGeometry(1, 5), material);
    puff.position.set(x, y, 0.15);
    puff.scale.set(s, s * 0.72, s * 0.9);
    group.add(puff);
  }
  group.rotation.y = -0.32;
  return { group, lights };
}

export class World {
  readonly root = new Group();
  readonly disc: Mesh;
  readonly cloudMaterial = new MeshStandardMaterial({
    color: "#ffffff",
    roughness: 1,
    // Clouds glow a little from inside instead of going grey underneath.
    emissive: "#ffffff",
    emissiveIntensity: 0.3,
  });
  private readonly server: ReturnType<typeof serverCloud>;
  private readonly leaves: Group[] = [];

  constructor() {
    const greens = ["#2f9a63", "#1f7d54", "#58b368", "#167052"];
    this.root.add(hills((i) => greens[i % greens.length] as string));
    this.root.add(clouds(this.cloudMaterial));

    const home = branch(3, { tint: ["#2fa866", "#1d8a57", "#72c25a", "#14704c"] });
    const away = branch(8, { tint: ["#1d8a57", "#8ccb52", "#2fa866", "#0f6a50"] });
    away.position.x = TRIP;
    this.leaves.push(home, away);
    this.root.add(home, away);

    this.server = serverCloud(this.cloudMaterial);
    this.server.group.position.set(SERVER_AT, -2.5, -3);
    this.root.add(this.server.group);

    this.disc = new Mesh(
      new CircleGeometry(1, 96),
      new MeshBasicMaterial({ color: "#fff3b0", fog: false, transparent: true }),
    );
    this.disc.renderOrder = -1;
    this.root.add(this.disc);
  }

  update(time: number): void {
    for (const [i, l] of this.server.lights.entries())
      (l.material as MeshBasicMaterial).color.set(
        Math.sin(time * 1.3 + i * 2) > 0.2 ? "#ffc233" : "#7b8798",
      );
    this.server.group.position.y = -2.5 + 0.08 * Math.sin(time * 0.8);
    for (const [i, l] of this.leaves.entries()) l.rotation.z = 0.008 * Math.sin(time * 0.9 + i);
  }
}
