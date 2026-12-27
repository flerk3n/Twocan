import {
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  type MeshBasicMaterial,
  type Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { Cargo } from "./cargo.ts";
import { clamp01, smooth, Toucan, type ToucanPose } from "./toucan.ts";
import { SERVER_AT, TRIP, World } from "./world.ts";

/**
 * The landing page's 3D flight. Two inputs drive it: `stage`, the scroll position measured in
 * sections (0 is the hero, 4 the landing), and `mood`, what the send card is doing.
 */

export type Mood =
  /** Nothing picked yet. */
  | "idle"
  /** Files are being dragged over the page: open the bill and lean in. */
  | "reach"
  /** Files picked: hold them. */
  | "holding"
  /** Files are moving: fly off, then stop drawing so the transfer has the machine to itself. */
  | "away"
  /** Everything arrived. */
  | "done";

type Sky = { fog: string; sun: string; ground: string; key: string; disc: string; cloud: string };
type Theme = { from: Sky; to: Sky; sunPower: number; skyPower: number };

/** `fog` must match the horizon colours in styles.css, so hills dissolve into the sky. */
const DAY: Theme = {
  from: {
    fog: "#c9f0ea",
    sun: "#ffffff",
    ground: "#bfe3cd",
    key: "#fff4d6",
    disc: "#fff0a3",
    cloud: "#ffffff",
  },
  to: {
    fog: "#ffc296",
    sun: "#fff0f5",
    ground: "#c98f6a",
    key: "#ffd2a1",
    disc: "#ff8a4c",
    cloud: "#ffe9e0",
  },
  sunPower: 2.5,
  skyPower: 2.1,
};
const NIGHT: Theme = {
  from: {
    fog: "#1b4a66",
    sun: "#a3c6ee",
    ground: "#1d5050",
    key: "#cfe2ff",
    disc: "#f3eed6",
    cloud: "#6f93b8",
  },
  to: {
    fog: "#8a3f5e",
    sun: "#a9a0e6",
    ground: "#3a2a4a",
    key: "#ffc9b0",
    disc: "#ffb08a",
    cloud: "#a57f9e",
  },
  sunPower: 2.5,
  skyPower: 2.3,
};

/** Where the bird sits in the frame at each stage, and how many world units tall the frame is. */
type Shot = { x: number; y: number; height: number; orbit: number };
const WIDE: Shot[] = [
  { x: 0.735, y: 0.56, height: 5.5, orbit: 0 },
  { x: 0.67, y: 0.5, height: 7.4, orbit: 0.3 },
  { x: 0.25, y: 0.46, height: 7, orbit: -0.28 },
  { x: 0.67, y: 0.36, height: 8.6, orbit: 0.12 },
  { x: 0.52, y: 0.55, height: 7.4, orbit: 0 },
];
const TALL: Shot[] = [
  { x: 0.54, y: 0.47, height: 11.4, orbit: 0 },
  { x: 0.5, y: 0.3, height: 11, orbit: 0.25 },
  { x: 0.37, y: 0.3, height: 12, orbit: -0.25 },
  { x: 0.5, y: 0.25, height: 13, orbit: 0.1 },
  { x: 0.27, y: 0.33, height: 14.5, orbit: 0 },
];
const STOPS = [0, 15.5, 28, SERVER_AT, TRIP];
const LAST = STOPS.length - 1;
const FOV = 26;
const DISC_DISTANCE = 120;
/** Roughly four seconds of bad frames at the lowest quality. */
const GIVE_UP_AFTER = 240;

const RESTING: ToucanPose = {
  flight: 0,
  beat: 0,
  curl: 0,
  headPitch: 0,
  headYaw: 0,
  gape: 0,
  blink: 0,
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Frame-rate independent easing towards a target. */
const damp = (from: number, to: number, rate: number, dt: number) =>
  lerp(from, to, 1 - Math.exp(-rate * dt));

/** Reads a per-stage table at a fractional stage, settling a little at each stop. */
function along(stage: number, at: (i: number) => number): number {
  const i = Math.min(LAST - 1, Math.floor(stage));
  const t = stage - i;
  return lerp(at(i), at(i + 1), lerp(t, smooth(0, 1, t), 0.7));
}

export type SceneOptions = {
  dark: boolean;
  reducedMotion: boolean;
  /** Drawing cannot keep up even at the lowest quality. The scene has stopped for good. */
  onTooSlow: () => void;
};

/** WebGL drawn by the processor. It would take the time that encryption and transfers need. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

function drawnBySoftware(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  return typeof name === "string" && SOFTWARE.test(name);
}

export class JourneyScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.5, 220);
  private readonly world = new World();
  private readonly bird = new Toucan();
  private readonly friend = new Toucan();
  private readonly cargo = new Cargo();
  private readonly flyer = new Group();
  private readonly hemisphere = new HemisphereLight();
  private readonly key = new DirectionalLight();
  private readonly fog = new Fog("#ffffff", 20, 74);

  private width = 1;
  private height = 1;
  private ratio = 1;
  private frame = 0;
  private last = 0;
  private time = 0;
  private slow = 0;
  private visible = false;

  private stage = 0;
  private target = 0;
  private mood: Mood = "idle";
  private theme: Theme;
  private readonly still: boolean;
  private readonly pointer = { x: 0, y: 0 };
  /** Eased values, so every change of input arrives as movement. */
  private readonly now = {
    lookX: 0,
    lookY: 0,
    present: 1,
    gape: 0,
    lean: 0,
    away: 0,
    joy: 0,
    swing: 0,
    swingSpeed: 0,
    flap: 0,
    speed: 0,
  };
  private readonly gripAt = new Vector3();

  /** Throws when WebGL is missing, or would be drawn by the processor instead of a graphics chip. */
  constructor(
    canvas: HTMLCanvasElement,
    private readonly options: SceneOptions,
  ) {
    this.still = options.reducedMotion;
    this.theme = options.dark ? NIGHT : DAY;
    this.renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    if (drawnBySoftware(this.renderer.getContext())) {
      this.renderer.dispose();
      throw new Error("no graphics chip");
    }
    this.scene.fog = this.fog;
    this.key.position.set(-5, 9, 8);
    this.flyer.add(this.bird.root);
    this.friend.root.position.set(TRIP + 3.75, 0.05, -0.2);
    this.friend.root.rotation.y = -2.74;
    this.friend.root.scale.setScalar(0.92);
    this.camera.add(this.world.disc);
    this.world.disc.position.z = -DISC_DISTANCE;
    this.scene.add(
      this.world.root,
      this.flyer,
      this.friend.root,
      this.cargo.root,
      this.hemisphere,
      this.key,
      this.key.target,
      this.camera,
    );
    this.warmUp();
  }

  /** Builds every shader and uploads every mesh now, so nothing stalls halfway through a scroll. */
  private warmUp(): void {
    const culled: Object3D[] = [];
    this.scene.traverse((o) => {
      if (o.frustumCulled) culled.push(o);
      o.frustumCulled = false;
    });
    // The parcel and the open wings start out hidden, so give them their turn.
    this.cargo.set(1, 0.5);
    this.bird.applyPose({ ...RESTING, flight: 0.4 });
    this.renderer.render(this.scene, this.camera);
    for (const o of culled) o.frustumCulled = true;
  }

  resize(width: number, height: number, devicePixelRatio: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.ratio = Math.min(devicePixelRatio, width < 700 ? 1.6 : 1.75);
    this.applySize();
    this.wake();
  }

  setStage(stage: number): void {
    const s = Math.min(LAST, Math.max(0, stage));
    this.target = this.still ? Math.round(s) : s;
    this.wake();
  }

  setMood(mood: Mood): void {
    if (mood === this.mood) return;
    // Coming back from a flight, it lands from outside the frame.
    this.mood = mood;
    if (mood === "holding") this.now.present = 0;
    if (mood === "done") this.now.joy = 1;
    this.wake();
  }

  setDark(dark: boolean): void {
    this.theme = dark ? NIGHT : DAY;
    this.wake();
  }

  /** Pointer position, -1 to 1 on both axes. The bird keeps an eye on it. */
  setPointer(x: number, y: number): void {
    this.pointer.x = x;
    this.pointer.y = y;
  }

  /** Off screen or in a background tab, nothing is drawn. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) this.wake();
    else this.sleep();
  }

  dispose(): void {
    this.sleep();
    this.scene.traverse((o) => {
      const mesh = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
      mesh.geometry?.dispose();
      mesh.material?.dispose();
    });
    this.renderer.dispose();
  }

  private applySize(): void {
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
  }

  private wake(): void {
    if (!this.visible || this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame((t) => this.tick(t));
  }

  private sleep(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private tick(at: number): void {
    this.frame = 0;
    const elapsed = at - this.last;
    this.last = at;
    // After a pause, continue from where things were instead of jumping.
    const dt = Math.min(0.05, Math.max(0.001, elapsed / 1000));
    this.update(dt);
    this.renderer.render(this.scene, this.camera);
    if (this.still) return;
    if (!this.keepsUp(elapsed)) {
      this.visible = false;
      this.options.onTooSlow();
      return;
    }
    const gone = this.mood === "away" && this.now.away > 0.995 && this.stage < 0.02;
    if (!gone && this.visible) this.frame = requestAnimationFrame((t) => this.tick(t));
  }

  /** Slow graphics: draw fewer pixels first, and stop altogether if that is not enough. */
  private keepsUp(elapsed: number): boolean {
    this.slow = elapsed > 26 ? this.slow + Math.min(6, elapsed / 26) : Math.max(0, this.slow - 0.5);
    // Giving up is final, so a busy moment on an otherwise capable machine must not cause it.
    if (this.slow <= (this.ratio <= 0.75 ? GIVE_UP_AFTER : 45)) return true;
    if (this.ratio <= 0.75) return elapsed < 50;
    this.ratio = Math.max(0.75, this.ratio * 0.7);
    this.slow = 0;
    this.applySize();
    return true;
  }

  private update(dt: number): void {
    const n = this.now;
    const ease = (from: number, to: number, rate: number) =>
      this.still ? to : damp(from, to, rate, dt);
    if (!this.still) this.time += dt;
    const before = this.stage;
    this.stage = ease(this.stage, this.target, 7);
    const s = this.stage;
    n.speed = ease(n.speed, (s - before) / dt, 6);

    const home = 1 - smooth(0.02, 0.2, s);
    n.present = ease(n.present, this.mood === "reach" || this.mood === "done" ? 1 - home : 1, 9);
    n.gape = ease(n.gape, this.mood === "reach" ? home : 0, 10);
    n.lean = ease(n.lean, this.mood === "reach" ? home : 0, 6);
    n.away = ease(n.away, this.mood === "away" ? 1 : 0, this.mood === "away" ? 1.7 : 4);
    n.joy = ease(n.joy, 0, 0.9);
    n.lookX = ease(n.lookX, this.pointer.x, 4);
    n.lookY = ease(n.lookY, this.pointer.y, 4);
    const away = n.away * home;

    const takeoff = smooth(0.06, 0.46, s);
    const landing = smooth(3.5, 3.93, s);
    const flight = Math.max(takeoff * (1 - landing), smooth(0.02, 0.2, away));
    this.placeBird(dt, s, flight, away, landing);
    this.placeCamera(s, away);
    this.light(s);
    this.world.update(this.time);
  }

  private placeBird(dt: number, s: number, flight: number, away: number, landing: number): void {
    const n = this.now;
    const t = this.time;
    const x = along(s, (i) => STOPS[i] as number);
    const cruise = 2.3 + 0.5 * Math.sin(s * 2.1);
    const bob = 0.1 * Math.sin(t * 2.1) * flight;
    const y = lerp(0.03, cruise, smooth(0.04, 0.75, s) * (1 - smooth(3.3, 3.95, s))) + bob;
    this.flyer.position.set(x + 11 * away * away, y + 5.5 * away * away, 1.4 * flight);

    // Turns towards the viewer on its way from looking home to looking ahead.
    const facing = smooth(0.08, 0.5, Math.max(s, away * 3));
    this.flyer.rotation.y = lerp(-2.72, -0.34, facing) - 0.08 * landing;
    this.flyer.rotation.z = lerp(0, 0.2, smooth(0.05, 0.4, s) * (1 - smooth(0.4, 1, s)));
    // Banks towards the viewer, which shows both wings.
    this.bird.root.rotation.x = (0.42 + 0.08 * Math.sin(t * 1.1)) * flight;

    // Harder wing beats at takeoff, landing and quick scrolling.
    const effort = 1 + 0.7 * Math.min(1, Math.abs(n.speed)) + 0.9 * away;
    n.flap += dt * 7.2 * effort;
    const braking = smooth(3.45, 3.75, s) * (1 - smooth(3.8, 3.95, s));
    const joy = n.joy * Math.abs(Math.sin(t * 9));
    const pose: ToucanPose = {
      flight: Math.max(flight, 0.32 * joy),
      beat: 0.24 + (0.74 + 0.25 * braking) * Math.sin(n.flap),
      curl: 0.1 + 0.5 * Math.sin(n.flap - 1.15),
      headPitch:
        -0.2 * n.lean +
        (1 - flight) * (0.05 * Math.sin(t * 0.9) - 0.1 * n.lookY + 0.1 * n.joy) +
        0.04 * flight * Math.sin(n.flap - 0.6),
      headYaw: (1 - flight) * (0.14 * Math.sin(t * 0.53) - 0.3 * n.lookX * (1 - landing)),
      gape: 0.16 + 0.84 * n.gape - 0.16 * (1 - n.present),
      blink: blinkAt(t),
    };
    this.bird.applyPose(pose);
    this.flyer.position.y += 0.35 * joy;

    // It hops once when the parcel arrives.
    const arrived = smooth(3.86, 4, s);
    const hop = Math.sin(clamp01((s - 3.8) / 0.2) * Math.PI);
    this.friend.applyPose({
      flight: 0.3 * hop,
      beat: 0.5 * hop * Math.sin(t * 16),
      curl: 0,
      headPitch: 0.07 * Math.sin(t * 1.05 + 2) + 0.12 * arrived,
      headYaw: 0.16 * Math.sin(t * 0.47 + 1) * (1 - arrived),
      gape: 0.35 * hop,
      blink: blinkAt(t + 1.7),
    });

    // The cargo hangs from the bill and swings with every change of speed.
    this.flyer.updateMatrixWorld(true);
    this.bird.grip.getWorldPosition(this.gripAt);
    this.cargo.root.position.copy(this.gripAt);
    const pull = -0.5 * Math.max(-1, Math.min(1, n.speed * 0.8)) * flight - 0.5 * away;
    if (this.still) n.swing = 0;
    else {
      n.swingSpeed += (pull + 0.05 * Math.sin(t * 1.9) - n.swing) * 46 * dt;
      n.swingSpeed *= Math.exp(-4.2 * dt);
      n.swing += n.swingSpeed * dt;
    }
    this.cargo.root.rotation.set(0, lerp(0.35, 0.1, flight), n.swing);
    this.cargo.set(n.present, smooth(1.3, 1.85, s));
  }

  private placeCamera(s: number, away: number): void {
    // The same breakpoint as the page layout around it.
    const shots = this.width < 1024 ? TALL : WIDE;
    const shot = (key: keyof Shot) => along(s, (i) => (shots[i] as Shot)[key]);
    // Framed for a typical shape of screen; narrower ones step back to fit the same width.
    const usual = shots === WIDE ? 1.5 : 0.46;
    const height = shot("height") * Math.max(1, usual / this.camera.aspect);
    const distance = height / 2 / Math.tan((FOV * Math.PI) / 360);
    // While it flies off, the camera stays at the branch.
    const x = this.flyer.position.x - 11 * away * away;
    const y = along(s, (i) => [0.95, 2.6, 2.1, 1.9, 1.1][i] as number);
    const orbit = shot("orbit") + 0.05 * this.now.lookX;
    this.camera.position.set(
      x + Math.sin(orbit) * distance,
      y + 0.35 + 0.12 * this.now.lookY,
      Math.cos(orbit) * distance,
    );
    this.camera.lookAt(x, y, 0);
    const [w, h] = [this.width, this.height];
    // Shifts the picture so the bird sits where the layout leaves room for it.
    this.camera.setViewOffset(w, h, (0.5 - shot("x")) * w, (0.5 - shot("y")) * h, w, h);
    this.fog.near = distance + 4;
    this.fog.far = distance + 52;
    this.key.target.position.set(x, y, 0);
    this.key.position.set(x - 5, y + 9, 8);

    // A big low sun (or moon) behind the bird, sinking as the trip goes on.
    const tall = 2 * DISC_DISTANCE * Math.tan((FOV * Math.PI) / 360);
    const wide = (tall * w) / h;
    // On phones it stays small enough to keep clear of the headline above the bird.
    const size =
      shots === TALL ? Math.min(0.14 * tall, 0.4 * wide) : Math.min(0.37 * tall, 0.46 * wide);
    this.world.disc.scale.setScalar(size * lerp(1, 0.8, smooth(0, 3, s)));
    this.world.disc.position.set(
      lerp(0.01, 0.06, s / LAST) * wide,
      (lerp(0.03, -0.02, s / LAST) - 0.05 * Math.sin((s / LAST) * Math.PI)) * tall,
      -DISC_DISTANCE,
    );
  }

  private light(s: number): void {
    const t = smooth(0.3, 3.8, s);
    const { from, to, sunPower, skyPower } = this.theme;
    // Mixed as plain sRGB numbers, the way CSS mixes the sky behind the canvas.
    const blend = (key: keyof Sky, out: Color) => {
      const a = new Color(from[key]).convertLinearToSRGB();
      const b = new Color(to[key]).convertLinearToSRGB();
      out.copy(a.lerp(b, t)).convertSRGBToLinear();
    };
    blend("fog", this.fog.color);
    blend("sun", this.hemisphere.color);
    blend("ground", this.hemisphere.groundColor);
    blend("key", this.key.color);
    blend("disc", (this.world.disc.material as MeshBasicMaterial).color);
    blend("cloud", this.world.cloudMaterial.color);
    this.world.cloudMaterial.emissive.copy(this.world.cloudMaterial.color);
    this.hemisphere.intensity = skyPower;
    this.key.intensity = sunPower;
  }
}

function blinkAt(t: number): number {
  const phase = (t + 0.6 * Math.sin(t * 0.31)) % 4.6;
  return phase < 0.16 ? Math.sin((phase / 0.16) * Math.PI) : 0;
}
