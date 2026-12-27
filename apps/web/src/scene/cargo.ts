import {
  BoxGeometry,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Shape,
  TorusGeometry,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/** What the toucan carries: a page that gets sealed inside a parcel. Hangs from y = 0. */
export class Cargo {
  readonly root = new Group();
  private readonly page = new Group();
  private readonly parcel = new Group();

  constructor() {
    const mat = (color: string, roughness = 0.7) => new MeshStandardMaterial({ color, roughness });
    const string = new Mesh(new TorusGeometry(0.13, 0.016, 10, 36), mat("#2559e6"));
    string.position.y = -0.12;

    const [w, h, fold, r] = [0.92, 1.16, 0.28, 0.08];
    const sheet = new Shape();
    sheet.moveTo(-w / 2 + r, -h / 2);
    sheet.lineTo(w / 2 - r, -h / 2);
    sheet.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
    sheet.lineTo(w / 2, h / 2 - fold);
    sheet.lineTo(w / 2 - fold, h / 2);
    sheet.lineTo(-w / 2 + r, h / 2);
    sheet.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
    sheet.lineTo(-w / 2, -h / 2 + r);
    sheet.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
    const paper = new Mesh(
      new ExtrudeGeometry(sheet, {
        depth: 0.05,
        bevelSize: 0.012,
        bevelThickness: 0.012,
        bevelSegments: 3,
      }),
      // Lit from within a little, so white paper stays white over green hills and at night.
      new MeshStandardMaterial({
        color: "#fffdf6",
        roughness: 0.8,
        emissive: "#fffdf6",
        emissiveIntensity: 0.28,
      }),
    );
    paper.position.z = -0.025;
    const corner = new Shape();
    corner.moveTo(w / 2 - fold, h / 2);
    corner.lineTo(w / 2 - fold, h / 2 - fold + 0.05);
    corner.quadraticCurveTo(w / 2 - fold, h / 2 - fold, w / 2 - fold + 0.05, h / 2 - fold);
    corner.lineTo(w / 2, h / 2 - fold);
    const flap = new Mesh(
      new ExtrudeGeometry(corner, { depth: 0.09, bevelEnabled: false }),
      mat("#ff6a13"),
    );
    flap.position.z = -0.045;
    this.page.add(paper, flap);
    for (const [i, len] of [0.36, 0.6, 0.6, 0.44].entries()) {
      for (const z of [0.04, -0.04]) {
        const line = new Mesh(new BoxGeometry(len, 0.05, 0.012), mat("#8fb4c9"));
        line.position.set(-0.3 + len / 2, 0.26 - i * 0.18, z);
        this.page.add(line);
      }
    }
    this.page.position.y = -0.78;

    const box = new Mesh(new RoundedBoxGeometry(1.16, 0.92, 0.62, 5, 0.09), mat("#2559e6", 0.5));
    const band = new Mesh(new RoundedBoxGeometry(0.22, 0.945, 0.645, 4, 0.05), mat("#ffc233", 0.5));
    band.position.x = -0.3;
    this.parcel.add(box, band);
    for (const z of [0.325, -0.325]) {
      const lock = new Group();
      lock.position.set(0.2, -0.04, z);
      const shackle = new Mesh(
        new TorusGeometry(0.085, 0.026, 12, 28, Math.PI),
        mat("#ffffff", 0.4),
      );
      shackle.position.y = 0.075;
      const plate = new Mesh(
        new RoundedBoxGeometry(0.27, 0.21, 0.05, 3, 0.03),
        mat("#ffffff", 0.4),
      );
      plate.position.y = -0.035;
      lock.add(shackle, plate);
      this.parcel.add(lock);
    }
    this.parcel.position.y = -0.7;
    this.root.add(string, this.page, this.parcel);
  }

  /** `present` 0 to 1 is being held at all; `sealed` 0 to 1 closes the parcel around the page. */
  set(present: number, sealed: number): void {
    this.root.visible = present > 0.01;
    this.root.scale.setScalar(Math.max(0.001, present));
    this.page.scale.setScalar(Math.max(0.001, 1 - 0.45 * sealed));
    this.page.visible = sealed < 0.97;
    this.parcel.visible = sealed > 0.02;
    // A small overshoot as the lid snaps shut.
    const pop = sealed + 0.12 * Math.sin(sealed * Math.PI);
    this.parcel.scale.setScalar(Math.max(0.001, pop));
    this.parcel.rotation.y = (1 - sealed) * -1.4;
  }
}
