/* The guide robot's "alive" layer: what it does while it stands on a step.
 * Pure maths, no three.js; robot3d.ts layers the result over the pose.
 *
 * Each pose has its own loop (built from value noise and sines with
 * unrelated periods, so it never reads as one fixed cycle), and every 4–8 s
 * a short extra (a look at the user, a glance, a nod, a hop, a stretch or a
 * shrug) eases in and back out. Offsets are Euler degrees added to the pose's
 * own angles, written for the unmirrored pose (robot3d mirrors them with the
 * pose); `y` moves the whole robot up or down, in model units.
 *
 * Bone directions, as the poses use them: x < 0 swings a limb forward (and
 * tips the head up), +z raises the robot's left arm (L, screen right) out
 * to the side and -z the right one, head +y turns toward screen right. */
import poseData from '../../data/robotPoses.json';
import type { RobotPose } from './robotPoses';

export type Euler3 = [number, number, number];
export type BoneOffsets = Record<string, Euler3>;

export interface AliveFrame {
  off: BoneOffsets;
  y: number;
}

const POSES = (poseData as unknown as { poses: Record<string, Record<string, Euler3>> }).poses;

type Extra = 'lookUser' | 'glance' | 'nod' | 'hop' | 'stretch' | 'shrug';

const EXTRAS: Record<RobotPose, Extra[]> = {
  idle: ['lookUser', 'glance', 'nod', 'hop', 'stretch', 'shrug'],
  wave: ['lookUser', 'nod', 'hop'],
  point: ['lookUser', 'glance', 'nod', 'hop'],
  think: ['lookUser', 'glance', 'nod'],
  explain: ['lookUser', 'glance', 'nod', 'shrug'],
  lean: ['lookUser', 'glance', 'nod', 'stretch', 'shrug'],
  celebrate: ['lookUser', 'nod'],
};

const EXTRA_SECONDS: Record<Extra, number> = {
  lookUser: 1.8,
  glance: 1.4,
  nod: 0.55,
  hop: 0.8,
  stretch: 1.9,
  shrug: 1.2,
};

/** Poses whose arm reaches toward the target (screen right when unmirrored). */
const SIDED = new Set<RobotPose>(['point', 'explain', 'lean']);

// ---- small signal helpers ----
const TAU = Math.PI * 2;
function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}
/** Smooth value noise in -1..1, about one bump per unit of t. */
function noise(t: number, seed: number): number {
  const x = t + seed * 17.31;
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return (hash(i) * (1 - u) + hash(i + 1) * u) * 2 - 1;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** 0 → 1 → 0 with eased ends over u in 0..1. */
const bell = (u: number) => (u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u) ** 2);
/** A soft on/off envelope: on for `on` seconds of every `period`. */
function bursts(t: number, period: number, on: number, seed: number): number {
  // A slowly drifting phase, so bursts don't land on a metronome.
  const p = (t + 0.6 * noise(t * 0.15, seed)) % period;
  return smooth(0, 0.35, p) * (1 - smooth(on - 0.35, on, p));
}
/** A short pulse (0..1..0, `width` s) once every `period` s, jittered. */
function pulses(t: number, period: number, width: number, seed: number): number {
  const p = (t + 0.5 * noise(t * 0.2, seed)) % period;
  return bell(p / width);
}

function add(o: BoneOffsets, bone: string, x: number, y: number, z: number) {
  const v = o[bone] ?? (o[bone] = [0, 0, 0]);
  v[0] += x;
  v[1] += y;
  v[2] += z;
}

/** Knees and hips bend by `c` (0..1): a crouch for bounces and hops.
 *  Returns how far to lower the robot so the feet stay on the floor (the
 *  feet sit on the canvas's bottom edge, so it must never go lower). */
function crouch(o: BoneOffsets, c: number): number {
  add(o, 'Lthigh', -16 * c, 0, 0);
  add(o, 'Rthigh', -16 * c, 0, 0);
  add(o, 'Lshin', 30 * c, 0, 0);
  add(o, 'Rshin', 30 * c, 0, 0);
  add(o, 'Lfoot', -14 * c, 0, 0);
  add(o, 'Rfoot', -14 * c, 0, 0);
  return -0.024 * c;
}

/** Tips the whole robot sideways by `deg` (robot3d's foot lock then lifts
 *  it so the lower foot stays on the floor). */
function tip(o: BoneOffsets, deg: number): number {
  add(o, 'root', 0, 0, deg);
  return 0;
}

// ---- the loop per pose ----
function poseLoop(pose: RobotPose, t: number, o: BoneOffsets): number {
  let y = 0;
  switch (pose) {
    case 'idle': {
      // Weight shift from foot to foot, and looking around.
      const shift = 0.7 * noise(t * 0.22, 1) + 0.3 * Math.sin(t * 0.9);
      y += tip(o, 2.6 * shift);
      add(o, 'hips', 0, 0, -2.5 * shift);
      add(o, 'chest', 0, 3 * noise(t * 0.3, 2), 1.8 * shift);
      add(o, 'head', 5 * noise(t * 0.35, 3), 28 * noise(t * 0.28, 4), 4 * noise(t * 0.4, 5));
      add(o, 'Lup', 3 * noise(t * 0.5, 6), 0, 0);
      add(o, 'Rup', 3 * noise(t * 0.5, 7), 0, 0);
      break;
    }
    case 'wave': {
      // The forearm swings side to side (~1.7 per second), in bursts.
      const on = bursts(t, 3.3, 2.1, 11);
      const w = Math.sin(t * TAU * 1.7);
      add(o, 'Rup', 0, on * (16 * w - 5), 4 * on * Math.sin(t * TAU * 1.7 + 0.9)); // + = toward the head
      add(o, 'Rhand', 0, 0, 16 * on * Math.sin(t * TAU * 1.7 - 0.8));
      add(o, 'head', 2 * noise(t * 0.5, 12), 5 * noise(t * 0.3, 13), 5 * on * Math.sin(t * TAU * 0.85));
      add(o, 'chest', 0, 2.5 * on * w, 0);
      break;
    }
    case 'point': {
      // "Look here": a little jab of the pointing arm every second or two,
      // and now and then a nod toward the target.
      const jab = pulses(t, 1.7, 0.42, 21);
      add(o, 'Lup', -4 * jab, 0, 9 * jab);
      add(o, 'Lfore', 0, 0, -10 * jab);
      add(o, 'Lhand', 0, 0, 16 * jab);
      add(o, 'chest', 0, 4 * jab, 0);
      const nod = pulses(t + 1.1, 3.6, 0.75, 22);
      add(o, 'head', 11 * nod + 2 * noise(t * 0.4, 23), 5 * nod + 4 * noise(t * 0.3, 24), 0);
      y += tip(o, 1.2 * noise(t * 0.25, 25));
      break;
    }
    case 'think': {
      // A slow head tilt, fingers tapping the chin, the odd look up.
      const tilt = Math.sin(t * TAU / 5.5) + 0.35 * noise(t * 0.3, 31);
      const up = pulses(t + 2, 6.3, 1.5, 32);
      add(o, 'head', -14 * up + 2 * noise(t * 0.4, 33), 5 * noise(t * 0.25, 34), 10 * tilt);
      const tapping = bursts(t + 0.7, 2.7, 1.3, 35);
      const tap = Math.max(0, Math.sin(t * TAU * 3.2));
      // Kept in front of the face: the hand tips away from the visor.
      add(o, 'Rhand', -12 * tapping * tap, 0, 0);
      add(o, 'Rfore', -4 * tapping * tap, 0, 0);
      add(o, 'chest', 0, 0, 2 * tilt);
      break;
    }
    case 'explain': {
      // The open hand talks: small up-down and turning moves, a light nod.
      const g = Math.sin(t * 2.7) + 0.5 * Math.sin(t * 4.3 + 1.3) + 0.35 * noise(t * 0.8, 41);
      add(o, 'Lfore', 12 * g, 0, 0);
      add(o, 'Lhand', 5 * Math.sin(t * 3.4 + 0.4), 20 * Math.sin(t * 2.2 + 0.6) + 7 * noise(t * 0.7, 42), 0);
      add(o, 'Lup', 0, 0, 4 * noise(t * 0.45, 43));
      add(o, 'head', 5 * Math.sin(t * 2.4 + 0.8) + 2 * noise(t * 0.5, 44), 4 * noise(t * 0.3, 45), 2 * noise(t * 0.35, 46));
      add(o, 'chest', 0, 3 * noise(t * 0.3, 47), 0);
      break;
    }
    case 'lean': {
      // A relaxed sway, and now and then a tap of the crossed foot.
      const sway = Math.sin(t * TAU / 4.6) + 0.4 * noise(t * 0.25, 51);
      y += tip(o, 2.4 * sway);
      add(o, 'chest', 0, 3 * noise(t * 0.3, 52), 2.2 * sway);
      add(o, 'head', 3 * noise(t * 0.4, 53), 8 * noise(t * 0.28, 54), 4 * sway);
      const tapping = bursts(t + 1.5, 4.8, 1.1, 55);
      add(o, 'Rfoot', -22 * tapping * Math.max(0, Math.sin(t * TAU * 2.6)), 0, 0);
      break;
    }
    case 'celebrate': {
      // A bounce with bent knees, arms pumping in time.
      const ph = t * TAU * 1.6;
      const down = (1 - Math.cos(ph)) / 2; // 0 = up, 1 = down
      y += crouch(o, 0.95 * down) + 0.02 * (1 - down) ** 3;
      const pump = Math.sin(ph + 0.6);
      add(o, 'Lup', 0, 0, 7 * pump);
      add(o, 'Rup', 0, 0, -7 * pump);
      add(o, 'Lfore', -14 * down, 0, 0);
      add(o, 'Rfore', -14 * down, 0, 0);
      add(o, 'head', 4 * down - 2, 6 * noise(t * 0.4, 61), 3 * Math.sin(ph * 0.5));
      add(o, 'chest', 3 * down, 0, 0);
      break;
    }
  }
  return y;
}

// ---- occasional extras ----
function extraMove(kind: Extra, u: number, side: number, pose: RobotPose, o: BoneOffsets): number {
  const e = bell(u);
  const base = poseAngles(pose);
  switch (kind) {
    case 'lookUser': {
      // Turn the head so the face points at the camera.
      const yaw = (base.root?.[1] ?? 0) + (base.chest?.[1] ?? 0) + (base.head?.[1] ?? 0);
      const e2 = smooth(0, 0.25, u) * (1 - smooth(0.75, 1, u));
      add(o, 'head', -0.7 * (base.head?.[0] ?? 0) * e2, -yaw * e2, -0.6 * (base.head?.[2] ?? 0) * e2);
      return 0;
    }
    case 'glance':
      add(o, 'head', 6 * e, 20 * side * e, 3 * side * e);
      return 0;
    case 'nod':
      add(o, 'head', 10 * e, 0, 0);
      return 0;
    case 'hop': {
      const sq = bell(u / 0.3) + bell((u - 0.62) / 0.38);
      const air = bell((u - 0.22) / 0.46);
      const down = crouch(o, 0.8 * sq);
      add(o, 'Lup', 0, 0, 8 * air);
      add(o, 'Rup', 0, 0, -8 * air);
      return 0.08 * air + down;
    }
    case 'stretch':
      add(o, 'chest', -7 * e, 0, 0);
      add(o, 'head', -10 * e, 0, 0);
      add(o, 'Lup', 0, 0, 24 * e);
      add(o, 'Lfore', -10 * e, 0, 0);
      if (pose !== 'lean') {
        add(o, 'Rup', 0, 0, -24 * e);
        add(o, 'Rfore', -10 * e, 0, 0);
      }
      return 0;
    case 'shrug':
      add(o, 'Lup', -6 * e, 0, 9 * e);
      add(o, 'Lfore', -26 * e, 0, 0);
      add(o, 'Lhand', 0, 25 * e, 0);
      if (pose !== 'lean') {
        add(o, 'Rup', -6 * e, 0, -9 * e);
        add(o, 'Rfore', -26 * e, 0, 0);
        add(o, 'Rhand', 0, -25 * e, 0);
      }
      add(o, 'head', 0, 0, 7 * side * e);
      add(o, 'chest', 0, 0, -2 * side * e);
      return 0;
  }
}

function poseAngles(pose: RobotPose): Record<string, Euler3 | undefined> {
  return POSES[pose] ?? POSES.idle;
}

/** One robot's alive state: call `reset` on a pose change, `frame` each frame. */
export class AliveState {
  private t = 0;
  private nextExtraAt = 0;
  private extra: { kind: Extra; t0: number; dur: number; side: number } | null = null;
  private pose: RobotPose = 'idle';

  reset(pose: RobotPose) {
    this.pose = pose;
    this.t = 0;
    this.extra = null;
    this.nextExtraAt = 4 + Math.random() * 4;
  }

  /** `dt` in seconds; `extrasAllowed` only when fully settled. */
  frame(dt: number, extrasAllowed: boolean): AliveFrame {
    this.t += dt;
    const t = this.t;
    const off: BoneOffsets = {};
    let y = poseLoop(this.pose, t, off);

    if (!this.extra && extrasAllowed && t >= this.nextExtraAt) {
      const list = EXTRAS[this.pose];
      const kind = list[Math.floor(Math.random() * list.length)];
      const side = SIDED.has(this.pose) ? 1 : Math.random() < 0.5 ? -1 : 1;
      this.extra = { kind, t0: t, dur: EXTRA_SECONDS[kind], side };
    }
    if (this.extra) {
      const u = (t - this.extra.t0) / this.extra.dur;
      if (u >= 1) {
        this.extra = null;
        this.nextExtraAt = t + 4 + Math.random() * 4;
      } else {
        y += extraMove(this.extra.kind, u, this.extra.side, this.pose, off);
      }
    }
    return { off, y };
  }
}
