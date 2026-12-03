import { useEffect, useRef } from 'react';

/** A green bar that empties as a quiz question's time runs out. It starts
 *  from the server's remaining time (so every screen agrees) and animates
 *  down to zero with the Web Animations API — smooth, no re-renders. */
export default function TimeBar({
  remainingMs,
  limitSeconds,
  receivedAt,
  className = '',
}: {
  remainingMs: number;
  limitSeconds: number;
  /** When remainingMs arrived (a new value restarts the animation). */
  receivedAt: number;
  className?: string;
}) {
  const fill = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = fill.current;
    if (!el) return;
    const limitMs = Math.max(1, limitSeconds * 1000);
    const left = Math.max(0, remainingMs - (Date.now() - receivedAt));
    const from = Math.min(1, left / limitMs);
    const animation = el.animate([{ transform: `scaleX(${from})` }, { transform: 'scaleX(0)' }], {
      duration: left,
      easing: 'linear',
      fill: 'forwards',
    });
    return () => animation.cancel();
  }, [remainingMs, limitSeconds, receivedAt]);

  return (
    <div
      role="progressbar"
      aria-label="Qalan vaxt"
      className={`h-3 w-full overflow-hidden rounded-full bg-white/20 ${className}`}
    >
      <div ref={fill} className="h-full w-full origin-left rounded-full bg-[#26890c]" />
    </div>
  );
}
