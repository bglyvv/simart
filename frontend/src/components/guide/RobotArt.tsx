import { useEffect, useRef, useState, type RefObject } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { DUR, EASE_OUT } from '../ui/motion';
import { POSES, type RobotMotion, type RobotPose } from './robotPoses';
import type { RobotController } from './robot3d';

/** THE ONE PLACE the guide's robot is drawn.
 *  - 3D: the model in assets/guide/robot.glb, posed from data/robotPoses.json.
 *    three.js and the model are loaded lazily by robot3d.ts the first time
 *    this mounts (only while a tour is open), and everything is disposed on
 *    unmount. Pose changes slerp; `motion` (from RobotActor) makes it walk.
 *  - Fallback: the pose's webp image (robotPoses.ts), shown until the 3D robot
 *    is ready, and kept when WebGL is missing or loading fails.
 *  The guide gives the robot a box (`className` sets its height and width);
 *  the robot fills it with its feet at the bottom. `flip` mirrors the pose,
 *  for the sided ones (point, explain, lean) to reach left instead of right.
 *  Only one RobotArt is mounted at a time, so there is one WebGL context. */
export default function RobotArt({
  pose = 'idle',
  flip = false,
  className = '',
  motion: motionRef,
}: {
  pose?: RobotPose;
  flip?: boolean;
  className?: string;
  motion?: RefObject<RobotMotion | null>;
}) {
  const reduceMotion = !!useReducedMotion();
  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<RobotController | null>(null);
  const [ready3d, setReady3d] = useState(false);
  // The latest pose, for the moment the 3D robot finishes loading.
  const latest = useRef({ pose, flip });
  useEffect(() => {
    latest.current = { pose, flip };
  }, [pose, flip]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    import('./robot3d')
      .then((m) => m.createRobot(host, { reduceMotion }))
      .then((ctrl) => {
        if (cancelled) {
          ctrl.dispose();
          return;
        }
        ctrl.setPose(latest.current.pose, latest.current.flip, true);
        ctrl.setMotionSource(motionRef ?? null);
        ctrlRef.current = ctrl;
        setReady3d(true);
      })
      .catch((err) => {
        // No WebGL, or the model didn't load: the image stays.
        if (!cancelled) console.warn('Bələdçi robotu 3D yüklənmədi, şəkil göstərilir:', err);
      });
    return () => {
      cancelled = true;
      ctrlRef.current?.dispose();
      ctrlRef.current = null;
      setReady3d(false);
    };
  }, [reduceMotion, motionRef]);

  useEffect(() => {
    ctrlRef.current?.setPose(pose, flip, false);
  }, [pose, flip, ready3d]);

  return (
    <div aria-hidden className={`pointer-events-none relative select-none ${className}`}>
      {!ready3d && (
        // A very gentle bob (3px), off under reduced motion.
        <motion.div
          className="absolute inset-0"
          animate={reduceMotion ? { y: 0 } : { y: [0, -3, 0] }}
          transition={reduceMotion ? { duration: 0 } : { duration: 3.2, ease: 'easeInOut', repeat: Infinity }}
        >
          <motion.img
            // A new key per pose/side: the new image pops in from slightly smaller.
            key={`${pose}:${flip ? 'l' : 'r'}`}
            src={POSES[pose] ?? POSES.idle}
            alt=""
            draggable={false}
            decoding="async"
            className="h-full w-full object-contain object-bottom"
            style={{ transformOrigin: '50% 100%' }}
            initial={reduceMotion ? false : { opacity: 0.35, scaleX: flip ? -0.94 : 0.94, scaleY: 0.94 }}
            animate={{ opacity: 1, scaleX: flip ? -1 : 1, scaleY: 1 }}
            transition={{ duration: DUR.pop, ease: EASE_OUT }}
          />
        </motion.div>
      )}
      {/* robot3d.ts puts its canvas in here. It is 1.5× the box's width
          (camera framing is by height, so the robot keeps its size) so an
          outstretched arm is never cut off at the side. */}
      <div
        ref={hostRef}
        className="absolute inset-y-0 -left-1/4 w-[150%]"
        style={{ opacity: ready3d ? 1 : 0, transition: 'opacity 200ms ease-out' }}
      />
    </div>
  );
}
