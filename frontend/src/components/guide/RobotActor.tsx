import { useEffect, useRef } from 'react';
import RobotArt from './RobotArt';
import type { RobotMotion, RobotPose } from './robotPoses';

/* The robot as its own character in the tour's overlay (desktop only). It
 * travels from where it stands to `spot` along a curved path, walking and
 * turning toward where it's going, then turns back to the user and blends
 * into the step's pose. A new `legKey` starts a new trip from wherever the
 * robot is now, so a click mid-trip simply turns it toward the new spot.
 * While `spot` is null (the next step is still being found) it finishes the
 * current trip, then waits. Position is written straight to the element's
 * transform each frame, never through React state. */

export const ACTOR_W = 112;
export const ACTOR_H = 144;

type Pt = { x: number; y: number };

interface Leg {
  key: string;
  from: Pt;
  to: Pt;
  t0: number;
  dur: number;
  arrived: boolean;
  told: boolean;
}

const easeInOutSine = (t: number) => -(Math.cos(Math.PI * t) - 1) / 2;

export default function RobotActor({
  spot,
  legKey,
  pose,
  flip,
  reduceMotion,
  onArrive,
}: {
  /** Top-left of the robot's box in viewport pixels; null = hold. */
  spot: Pt | null;
  legKey: string;
  pose: RobotPose;
  flip: boolean;
  reduceMotion: boolean;
  /** Called once per leg, just before the robot lands. */
  onArrive: (legKey: string) => void;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<RobotMotion | null>({ walking: false, dirX: 0, speed: 0 });
  const input = useRef({ spot, legKey, reduceMotion, onArrive });
  useEffect(() => {
    input.current = { spot, legKey, reduceMotion, onArrive };
  });

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    let pos: Pt | null = null;
    let leg: Leg | null = null;
    let last = performance.now();
    let raf = 0;
    const motion = motionRef.current!;

    const place = (p: Pt) => {
      el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
    };
    const fadeIn = () => {
      el.style.visibility = 'visible';
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const { spot, legKey, reduceMotion, onArrive } = input.current;

      // First appearance: just stand there.
      if (!pos) {
        if (!spot) return;
        pos = { ...spot };
        leg = { key: legKey, from: pos, to: pos, t0: now, dur: 0, arrived: true, told: true };
        place(pos);
        fadeIn();
        onArrive(legKey);
        return;
      }

      // A new trip.
      if (spot && leg?.key !== legKey) {
        const dist = Math.hypot(spot.x - pos.x, spot.y - pos.y);
        const jump = reduceMotion || dist < 6;
        leg = {
          key: legKey,
          from: { ...pos },
          to: { ...spot },
          t0: now,
          dur: jump ? 0 : Math.min(1500, Math.max(520, 320 + dist * 1.15)),
          arrived: jump,
          told: jump,
        };
        if (jump) {
          pos = { ...spot };
          place(pos);
          if (reduceMotion && dist >= 6) fadeIn();
          onArrive(legKey);
        }
      }
      if (!leg) return;
      if (spot && leg.key === legKey) {
        // The end follows scrolling; a sudden big move (a layout change after
        // landing) becomes a short walk instead of a jump.
        if (leg.arrived && !reduceMotion && Math.hypot(spot.x - leg.to.x, spot.y - leg.to.y) > 140) {
          leg = { ...leg, from: { ...pos }, t0: now, dur: 600, arrived: false };
        }
        leg.to = { ...spot };
      }

      const prev = pos;
      if (leg.arrived) {
        pos = { ...leg.to };
        motion.walking = false;
        motion.speed = 0;
      } else {
        const t = Math.min(1, (now - leg.t0) / leg.dur);
        const e = easeInOutSine(t);
        // A quadratic curve that bows upward (a gentle arc, not a line).
        const { from, to } = leg;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy) || 1;
        let nx = -dy / len;
        let ny = dx / len;
        if (ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        const bow = Math.min(110, len * 0.22);
        const cx = (from.x + to.x) / 2 + nx * bow;
        const cy = (from.y + to.y) / 2 + ny * bow;
        const u = 1 - e;
        pos = {
          x: u * u * from.x + 2 * u * e * cx + e * e * to.x,
          y: u * u * from.y + 2 * u * e * cy + e * e * to.y,
        };
        const vx = (pos.x - prev.x) / dt;
        const vy = (pos.y - prev.y) / dt;
        const v = Math.hypot(vx, vy);
        motion.walking = t < 0.9;
        motion.speed = v;
        // Turn toward the travel direction; mostly-vertical trips stay 3/4 on.
        if (v > 20) motion.dirX = Math.max(-1, Math.min(1, (vx / v) * 1.4));
        if (t >= 0.82 && !leg.told) {
          leg.told = true;
          onArrive(leg.key);
        }
        if (t >= 1) leg.arrived = true;
      }
      place(pos);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      ref={elRef}
      aria-hidden
      className="pointer-events-none absolute left-0 top-0"
      style={{ width: ACTOR_W, height: ACTOR_H, visibility: 'hidden', willChange: 'transform' }}
    >
      <RobotArt pose={pose} flip={flip} motion={motionRef} className="h-full w-full" />
    </div>
  );
}
