/* The guide robot in 3D. Loaded lazily (dynamic import from RobotArt.tsx), so
 * three.js and the model never reach the main bundle: they are fetched the
 * first time a tour opens.
 *
 * The model (assets/guide/robot.glb) is one SkinnedMesh with a 15-bone
 * skeleton, about 1.9 units tall, feet at y≈-0.95, facing +z. Poses come from
 * data/robotPoses.json (XYZ Euler degrees per bone, local rotation from an
 * identity rest pose; 'root' turns or leans the whole robot). They are the
 * angles the fallback webp images were rendered from, with the same camera
 * (fov 26°, from +z) and lights, so the 3D robot and the images match. */
import {
  Bone,
  DirectionalLight,
  Euler,
  Group,
  HemisphereLight,
  MathUtils,
  Mesh,
  NeutralToneMapping,
  PerspectiveCamera,
  Quaternion,
  SRGBColorSpace,
  Scene,
  SkinnedMesh,
  Texture,
  Vector3,
  WebGLRenderer,
  type Material,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import robotUrl from '../../assets/guide/robot.glb?url';
import poseData from '../../data/robotPoses.json';
import type { RobotMotion, RobotPose } from './robotPoses';
import { AliveState, type BoneOffsets, type Euler3 } from './robotAlive';
import { refineArmWeights } from './robotSkin';

const POSE_TABLE = (poseData as unknown as { poses: Record<string, Record<string, Euler3>> }).poses;

const BONES = [
  'root', 'hips', 'chest', 'head',
  'Lup', 'Lfore', 'Lhand', 'Rup', 'Rfore', 'Rhand',
  'Lthigh', 'Lshin', 'Lfoot', 'Rthigh', 'Rshin', 'Rfoot',
] as const;
type BoneName = (typeof BONES)[number];

const POSE_MS = 460; // a pose change: slerp per bone, ease-in-out
const WALK_TAU = 0.11; // seconds; how fast the walk blends in and out
const YAW_TAU = 0.13; // seconds; how fast the robot turns toward its travel
const MAX_WALK_YAW = MathUtils.degToRad(78);
const ALIVE_TAU = 0.13; // seconds; the alive loop blends in over ~0.4 s
const ANKLE_FLOOR = -0.72; // the ankles' height standing straight (from the skeleton)
const ALIVE_OUT_S = 0.16; // seconds; the old pose's loop fades out this fast
// Camera framing: the band y = VIEW_BOTTOM … VIEW_TOP (at z = 0) fills the
// canvas height, with raised arms fitting at the top. VIEW_BOTTOM puts the
// soles (y = -0.952, toes reaching z = +0.245, nearer the camera and so
// projected lower) on the bottom edge at rest, also when the robot is turned
// (point, lean), so they are never cut flat and a hop visibly leaves the
// floor. Measured in the browser, not just solved.
const FOV = 26;
const VIEW_BOTTOM = -1.03;
const VIEW_TOP = 1.13;

const rad = MathUtils.degToRad;
const quatOf = (e: Euler3) => new Quaternion().setFromEuler(new Euler(rad(e[0]), rad(e[1]), rad(e[2]), 'XYZ'));

/** A mirror image of the pose across the robot's middle (the rig is
 *  symmetric with identity rests): swap L and R, negate the y and z turns. */
function mirrored(p: Record<string, Euler3>): Record<string, Euler3> {
  const out: Record<string, Euler3> = {};
  for (const [k, v] of Object.entries(p)) {
    const name = k.startsWith('L') ? `R${k.slice(1)}` : k.startsWith('R') ? `L${k.slice(1)}` : k;
    out[name] = [v[0], -v[1], -v[2]];
  }
  return out;
}

function poseEulers(name: RobotPose, mirror: boolean): Record<string, Euler3> {
  const base = POSE_TABLE[name] ?? POSE_TABLE.idle;
  return mirror ? mirrored(base) : base;
}

function poseQuats(name: RobotPose, mirror: boolean): Record<BoneName, Quaternion> {
  const base = POSE_TABLE[name] ?? POSE_TABLE.idle;
  const p = mirror ? mirrored(base) : base;
  const out = {} as Record<BoneName, Quaternion>;
  for (const b of BONES) out[b] = p[b] ? quatOf(p[b]) : new Quaternion();
  return out;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export interface RobotController {
  setPose(pose: RobotPose, mirror: boolean, instant: boolean): void;
  /** Where the walk/turn signal comes from (RobotActor writes it every frame). */
  setMotionSource(src: { current: RobotMotion | null } | null): void;
  dispose(): void;
}

/** Draws the robot into a new canvas filling `host` (a fresh canvas each
 *  time: a disposed renderer loses its canvas's context for good). */
export async function createRobot(host: HTMLElement, opts: {
    reduceMotion: boolean;
    /** Turns the whole scene (radians), only for checking the robot from the side. */
    viewYaw?: number;
  },
): Promise<RobotController> {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
  // No WebGL 2: throw, and RobotArt keeps the image. (Made here rather than
  // by three.js, which would log its own console error first.)
  const context = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    depth: true,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: 'low-power',
  });
  if (!context) throw new Error('WebGL 2 is not available');
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, powerPreference: 'low-power' });
  host.appendChild(canvas);
  let disposed = false;
  const scene = new Scene();
  try {
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = NeutralToneMapping;

    // Soft light: a sky/ground hemisphere, a key from the front-top-right and
    // a faint lilac rim from behind-left.
    scene.add(new HemisphereLight(0xffffff, 0x9988cc, 2.0));
    const key = new DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 4);
    scene.add(key);
    const rim = new DirectionalLight(0xd9ccff, 1.0);
    rim.position.set(-3, 1, -2);
    scene.add(rim);

    const gltf = await new GLTFLoader().loadAsync(robotUrl);
    const rig = new Group(); // takes the 'root' rotation and the walk bob
    rig.add(gltf.scene);
    const stage = new Group();
    stage.rotation.y = opts.viewYaw ?? 0;
    stage.add(rig);
    scene.add(stage);

    let mesh: SkinnedMesh | null = null;
    gltf.scene.traverse((o) => {
      if (!mesh && (o as SkinnedMesh).isSkinnedMesh) mesh = o as SkinnedMesh;
    });
    if (!mesh) throw new Error('robot.glb has no SkinnedMesh');
    const skinned: SkinnedMesh = mesh;
    // The file stores the joint positions only in the inverse bind matrices;
    // pose() rebuilds every bone's rest transform from them.
    skinned.skeleton.pose();
    skinned.frustumCulled = false;
    // Clean elbow and wrist bends (robotSkin.ts explains why).
    refineArmWeights(skinned);
    const bones = {} as Record<Exclude<BoneName, 'root'>, Bone>;
    for (const b of skinned.skeleton.bones) (bones as Record<string, Bone>)[b.name] = b;
    for (const b of BONES) if (b !== 'root' && !bones[b]) throw new Error(`robot.glb has no bone ${b}`);

    const gl = renderer.getContext();
    const camera = new PerspectiveCamera(FOV, 1, 0.1, 50);
    const centreY = (VIEW_TOP + VIEW_BOTTOM) / 2;
    const dist = (VIEW_TOP - VIEW_BOTTOM) / 2 / Math.tan(rad(FOV / 2));
    camera.position.set(0, centreY, dist);
    camera.lookAt(0, centreY, 0);

    // ---- size: follow the canvas's CSS box, DPR capped at 2 ----
    let cssW = 0;
    let cssH = 0;
    const resize = () => {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === cssW && h === cssH) return;
      cssW = w;
      cssH = h;
      if (!w || !h) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    // ---- pose state ----
    const cur = poseQuats('idle', false);
    const from = poseQuats('idle', false);
    let to = poseQuats('idle', false);
    let poseT0 = -Infinity;
    // The alive layer (robotAlive.ts): a loop per pose plus occasional extras.
    // Each pose gets its own loop, applied relative to that pose's own angles.
    // On a pose change the old loop fades out fast (ALIVE_OUT_S, while the
    // pose layer has barely started moving) and is dropped; the new one fades
    // in once the new pose has settled and the robot isn't walking.
    interface Loop {
      alive: AliveState;
      pose: RobotPose;
      mirror: boolean;
      euler: Record<string, Euler3>;
      quat: Record<BoneName, Quaternion>;
      w: number;
      retiring: boolean;
    }
    const newLoop = (pose: RobotPose, mirror: boolean): Loop => {
      const alive = new AliveState();
      alive.reset(pose);
      return { alive, pose, mirror, euler: poseEulers(pose, mirror), quat: poseQuats(pose, mirror), w: 0, retiring: false };
    };
    let loops: Loop[] = [newLoop('idle', false)];
    const aliveQ = new Quaternion();
    const footPos = new Vector3();
    const baseInv = new Quaternion();
    const offsets: { loop: Loop; off: BoneOffsets }[] = [];
    let motionSrc: { current: RobotMotion | null } | null = null;
    let walkW = 0;
    let yaw = 0;
    let phase = 0;
    const walkQ = {} as Record<BoneName, Quaternion>;
    for (const b of BONES) walkQ[b] = new Quaternion();
    const tmpE = new Euler();
    const tmpQ = new Quaternion();
    const setE = (q: Quaternion, x: number, y: number, z: number) =>
      q.setFromEuler(tmpE.set(rad(x), rad(y), rad(z), 'XYZ'));

    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (!cssW || !cssH || gl.isContextLost()) return;

      // Pose layer: slerp from where it was to the new pose.
      const k = easeInOut(Math.min(1, (now - poseT0) / POSE_MS));
      for (const b of BONES) cur[b].slerpQuaternions(from[b], to[b], k);

      // Walk layer: a procedural cycle, blended over the pose while moving.
      const m = motionSrc?.current;
      const walking = !opts.reduceMotion && !!m?.walking;
      walkW += ((walking ? 1 : 0) - walkW) * (1 - Math.exp(-dt / WALK_TAU));
      if (walking && m) yaw += (m.dirX * MAX_WALK_YAW - yaw) * (1 - Math.exp(-dt / YAW_TAU));
      const speed = m?.speed ?? 0;
      phase += dt * Math.PI * 2 * Math.min(2.1, 1.1 + speed / 900);
      const s = Math.sin(phase);
      const lift = (v: number) => Math.max(0, v);
      if (walkW > 0.001) {
        walkQ.root.setFromEuler(tmpE.set(0, yaw, 0, 'XYZ'));
        setE(walkQ.hips, 0, s * 6, 0);
        setE(walkQ.chest, 5, -s * 8, 0);
        setE(walkQ.head, -3, s * 4, 0);
        setE(walkQ.Lthigh, -s * 30, 0, 2);
        setE(walkQ.Rthigh, s * 30, 0, -2);
        setE(walkQ.Lshin, 8 + 30 * lift(Math.sin(phase - 1.2)), 0, 0);
        setE(walkQ.Rshin, 8 + 30 * lift(-Math.sin(phase - 1.2)), 0, 0);
        setE(walkQ.Lfoot, -6 + s * 10, 0, 0);
        setE(walkQ.Rfoot, -6 - s * 10, 0, 0);
        setE(walkQ.Lup, s * 28, 0, -6);
        setE(walkQ.Rup, -s * 28, 0, 6);
        setE(walkQ.Lfore, -28 + s * 10, 0, 0);
        setE(walkQ.Rfore, -28 - s * 10, 0, 0);
        walkQ.Lhand.identity();
        walkQ.Rhand.identity();
      }

      // Alive layer: only on a settled pose, never while walking or under
      // reduced motion (then the robot stands still).
      const settled = now - poseT0 >= POSE_MS;
      const aliveOn = !opts.reduceMotion && settled && !walking && walkW < 0.05;
      offsets.length = 0;
      let aliveY = 0;
      for (const loop of loops) {
        if (loop.retiring) loop.w = Math.max(0, loop.w - dt / ALIVE_OUT_S);
        else loop.w += ((aliveOn ? 1 : 0) - loop.w) * (1 - Math.exp(-dt / ALIVE_TAU));
      }
      loops = loops.filter((l) => !l.retiring || l.w > 0);
      if (!opts.reduceMotion) {
        for (const loop of loops) {
          if (loop.w < 0.001) continue;
          const f = loop.alive.frame(dt, !loop.retiring && aliveOn && loop.w > 0.9);
          offsets.push({ loop, off: loop.mirror ? mirrored(f.off) : f.off });
          aliveY += loop.w * f.y;
        }
      }

      // Final rotation per bone, plus a slow breath on the chest and head.
      const breath = opts.reduceMotion ? 0 : Math.sin(now / 1000 * 1.85);
      for (const b of BONES) {
        const q = b === 'root' ? rig.quaternion : bones[b].quaternion;
        q.copy(cur[b]);
        for (const { loop, off: offs } of offsets) {
          const off = offs[b];
          if (!off) continue;
          // The loop's pose angles plus the offset, as a turn relative to that
          // pose, applied on top of wherever the pose layer is.
          const e = loop.euler[b] ?? [0, 0, 0];
          aliveQ.setFromEuler(tmpE.set(rad(e[0] + off[0]), rad(e[1] + off[1]), rad(e[2] + off[2]), 'XYZ'));
          aliveQ.premultiply(baseInv.copy(loop.quat[b]).invert());
          tmpQ.identity().slerp(aliveQ, loop.w);
          q.multiply(tmpQ);
        }
        if (walkW > 0.001) q.slerp(walkQ[b], walkW);
        if (b === 'chest') q.multiply(setE(tmpQ, breath * 1.6, 0, 0));
        else if (b === 'head') q.multiply(setE(tmpQ, Math.sin(now / 1000 * 1.85 - 0.7) * (opts.reduceMotion ? 0 : 1.1), 0, 0));
      }
      rig.position.y = walkW * Math.abs(Math.sin(phase)) * 0.035 + aliveY;
      // Foot lock: never let an ankle sink below its standing height (a tip
      // or a crouch would otherwise push a sole through the canvas's bottom
      // edge); lifting is fine, so hops and the walk bob still leave the floor.
      rig.updateMatrixWorld(true);
      const lowest = Math.min(bones.Lfoot.getWorldPosition(footPos).y, bones.Rfoot.getWorldPosition(footPos).y);
      if (lowest < ANKLE_FLOOR) rig.position.y += ANKLE_FLOOR - lowest;

      renderer.render(scene, camera);
    };

    // Render only while the tab is visible.
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();

    return {
      setPose(pose, mirror, instant) {
        for (const b of BONES) from[b].copy(cur[b]);
        to = poseQuats(pose, mirror);
        const active = loops.find((l) => !l.retiring);
        if (!active || active.pose !== pose || active.mirror !== mirror) {
          if (instant || opts.reduceMotion) loops = [];
          for (const l of loops) l.retiring = true;
          loops.push(newLoop(pose, mirror));
        }
        poseT0 = instant || opts.reduceMotion ? -Infinity : performance.now();
      },
      setMotionSource(src) {
        motionSrc = src;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        cancelAnimationFrame(raf);
        document.removeEventListener('visibilitychange', onVisibility);
        ro.disconnect();
        disposeScene(scene);
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
      },
    };
  } catch (err) {
    disposed = true;
    disposeScene(scene);
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    throw err;
  }
}

function disposeScene(scene: Scene) {
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mats = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as Material[];
    for (const mat of mats) {
      if (!mat) continue;
      for (const v of Object.values(mat)) if (v instanceof Texture) v.dispose();
      mat.dispose();
    }
    (o as SkinnedMesh).skeleton?.dispose?.();
  });
}
