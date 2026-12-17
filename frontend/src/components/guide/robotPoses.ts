/* The guide robot's pose names and its fallback images.
 *
 * Where the robot comes from (see RobotArt.tsx, THE ONE PLACE it is drawn):
 * - 3D: assets/guide/robot.glb, posed from data/robotPoses.json by
 *   robot3d.ts (loaded lazily, only when a tour opens);
 * - images: the webp files below, one per pose, shown while the 3D robot
 *   loads, when WebGL isn't available, or when loading fails.
 *
 * The images share one camera, scale and canvas (433×543, transparent, feet
 * at the bottom edge), so swapping poses never changes the robot's size. As
 * seen on screen, `point`, `explain` and `lean` reach to the RIGHT; RobotArt's
 * `flip` mirrors them so they reach left (in 3D the pose itself is mirrored). */
import idle from '../../assets/guide/robot-idle.webp';
import wave from '../../assets/guide/robot-wave.webp';
import point from '../../assets/guide/robot-point.webp';
import think from '../../assets/guide/robot-think.webp';
import explain from '../../assets/guide/robot-explain.webp';
import lean from '../../assets/guide/robot-lean.webp';
import celebrate from '../../assets/guide/robot-celebrate.webp';

export type RobotPose = 'idle' | 'wave' | 'point' | 'think' | 'explain' | 'lean' | 'celebrate';

/** How the robot is moving across the screen (RobotActor writes it each frame;
 *  the 3D robot walks and turns toward `dirX`: -1 = screen left, 1 = right). */
export interface RobotMotion {
  walking: boolean;
  dirX: number;
  /** Screen speed in px/s, for the step rate. */
  speed: number;
}

export const POSES: Record<RobotPose, string> = { idle, wave, point, think, explain, lean, celebrate };

/** Poses whose arm reaches to one side, so mirroring them changes the meaning. */
export const SIDED_POSES: ReadonlySet<RobotPose> = new Set(['point', 'explain', 'lean']);

let preloaded = false;
/** Fetches and decodes every pose once, so the first swap never shows an empty box. */
export function preloadRobotPoses() {
  if (preloaded) return;
  preloaded = true;
  for (const src of Object.values(POSES)) {
    const img = new Image();
    img.src = src;
    img.decode?.().catch(() => {});
  }
}

