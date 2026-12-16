import { motion, useReducedMotion } from 'framer-motion';
import { DUR, EASE_OUT } from '../ui/motion';

/** The bomb shown between questions when a double-points question is coming
 *  (the server's "intro" phase, 4 s; the question's timer starts after it).
 *  Timeline: the bomb drops in, its fuse burns down with a spark, it shakes,
 *  explodes (flash, shock ring, sparks), and a gold "2×" pops out of the blast. */

const EXPLODE = 2.3; // seconds into the intro when the bomb goes off

// Points along the fuse from its tip to the bomb (the cubic in FUSE_PATH).
const SPARK_X = [165, 151.8, 145.9, 141.2, 132];
const SPARK_Y = [18, 24.7, 33.9, 45.1, 58];
const FUSE_PATH = 'M132 58 C 150 40, 140 25, 165 18';

const PARTICLE_COLORS = ['#ffd23f', '#ff8c1a', '#e21b3c', '#ffffff', '#ffb703'];

export function BombIntro({ big = true }: { big?: boolean }) {
  const reduce = useReducedMotion();
  if (reduce) return <CalmIntro big={big} />;
  return <ExplodingIntro big={big} />;
}

/** Reduced motion: no bomb, shake or white flash (flashes are hard on
 *  photosensitive children) — the "2× İKİQAT XAL!" card just fades in. */
function CalmIntro({ big }: { big: boolean }) {
  return (
    <div className="pointer-events-none relative flex flex-1 flex-col items-center justify-center" aria-live="polite">
      <motion.div
        className="flex flex-col items-center"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.4, ease: EASE_OUT }}
      >
        <div
          className={`flex items-center justify-center rounded-full bg-[#d89e00] font-black text-white shadow-[0_0_60px_rgba(216,158,0,0.7)] ${
            big ? 'size-56 text-8xl' : 'size-36 text-6xl'
          }`}
        >
          2×
        </div>
        <p className={`mt-6 font-display font-black tracking-wide text-white ${big ? 'text-6xl' : 'text-3xl'}`}>İKİQAT XAL!</p>
      </motion.div>
    </div>
  );
}

function ExplodingIntro({ big }: { big: boolean }) {
  const size = big ? 320 : 220;
  const particles = Array.from({ length: 16 }, (_, i) => {
    const angle = (i / 16) * Math.PI * 2;
    const dist = (big ? 260 : 170) * (0.75 + (i % 3) * 0.15);
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist, color: PARTICLE_COLORS[i % PARTICLE_COLORS.length] };
  });

  return (
    <div className="pointer-events-none relative flex flex-1 flex-col items-center justify-center overflow-hidden" aria-live="polite">
      <span className="sr-only">İkiqat xal sualı gəlir</span>

      {/* the bomb */}
      <motion.div
        style={{ width: size, height: size }}
        initial={{ y: -400, scale: 1, rotate: 0, opacity: 1 }}
        animate={{
          y: [-400, 0, -18, 0, 0, 0],
          rotate: [0, 0, 0, -6, 7, -9, 10, -12, 0],
          scale: [1, 1, 1, 1.05, 1.1, 1.18, 0],
          opacity: [1, 1, 1, 1, 1, 1, 0],
        }}
        transition={{
          y: { duration: 0.7, times: [0, 0.55, 0.75, 0.9, 0.95, 1], ease: 'easeOut' },
          rotate: { duration: EXPLODE, times: [0, 0.5, 0.65, 0.72, 0.78, 0.84, 0.9, 0.96, 1] },
          scale: { duration: EXPLODE + 0.1, times: [0, 0.5, 0.6, 0.7, 0.8, 0.95, 1] },
          opacity: { duration: EXPLODE + 0.1, times: [0, 0.5, 0.6, 0.7, 0.8, 0.95, 1] },
        }}
        className="absolute"
      >
        <svg viewBox="0 0 200 200" className="size-full drop-shadow-[0_20px_40px_rgba(0,0,0,0.5)]">
          <defs>
            <radialGradient id="bomb-body" cx="35%" cy="35%" r="70%">
              <stop offset="0%" stopColor="#4a4a63" />
              <stop offset="60%" stopColor="#1d1d2b" />
              <stop offset="100%" stopColor="#0b0b12" />
            </radialGradient>
            <radialGradient id="spark-glow">
              <stop offset="0%" stopColor="#fff7c2" />
              <stop offset="45%" stopColor="#ffd23f" />
              <stop offset="100%" stopColor="#ff8c1a" stopOpacity="0" />
            </radialGradient>
          </defs>
          {/* glow building up before the blast */}
          <motion.circle
            cx="90"
            cy="122"
            r="66"
            fill="#e21b3c"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 0, 0.35, 0.6] }}
            transition={{ duration: EXPLODE, times: [0, 0.6, 0.85, 1] }}
            style={{ filter: 'blur(14px)' }}
          />
          <circle cx="90" cy="122" r="58" fill="url(#bomb-body)" />
          <ellipse cx="70" cy="98" rx="16" ry="10" fill="#ffffff" opacity="0.18" transform="rotate(-30 70 98)" />
          <rect x="113" y="55" width="26" height="20" rx="4" fill="#2d2d40" transform="rotate(38 126 65)" />
          {/* the fuse burns down from its tip */}
          <motion.path
            d={FUSE_PATH}
            fill="none"
            stroke="#c8a25f"
            strokeWidth="5"
            strokeLinecap="round"
            initial={{ pathLength: 1 }}
            animate={{ pathLength: [1, 1, 0] }}
            transition={{ duration: EXPLODE - 0.1, times: [0, 0.3, 1], ease: 'linear' }}
          />
          {/* the spark travelling along the fuse */}
          <motion.g
            animate={{ opacity: [1, 1, 0] }}
            transition={{ duration: EXPLODE, times: [0, 0.97, 1] }}
          >
            <motion.circle
              r="11"
              fill="url(#spark-glow)"
              initial={{ cx: SPARK_X[0], cy: SPARK_Y[0] }}
              animate={{ cx: [SPARK_X[0], ...SPARK_X], cy: [SPARK_Y[0], ...SPARK_Y], scale: [1, 1.4, 0.9, 1.5, 1, 1.4] }}
              transition={{ duration: EXPLODE - 0.1, times: [0, 0.3, 0.47, 0.65, 0.82, 1], ease: 'linear' }}
            />
          </motion.g>
        </svg>
      </motion.div>

      {/* the explosion: shock rings, sparks and a white flash */}
      {[0, 0.12].map((d) => (
        <motion.div
          key={d}
          className="absolute rounded-full border-[10px] border-[#ffd23f]"
          style={{ width: size * 0.5, height: size * 0.5 }}
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: [0, 0, 4.5], opacity: [0, 1, 0] }}
          transition={{ duration: 0.9, delay: EXPLODE + d, times: [0, 0.05, 1], ease: 'easeOut' }}
        />
      ))}
      {particles.map((p, i) => (
        <motion.span
          key={i}
          className="absolute size-4 rounded-full"
          style={{ backgroundColor: p.color, boxShadow: `0 0 12px ${p.color}` }}
          initial={{ x: 0, y: 0, opacity: 0, scale: 0 }}
          animate={{ x: [0, p.x], y: [0, p.y], opacity: [1, 0], scale: [1.4, 0.4] }}
          transition={{ duration: 1, delay: EXPLODE, ease: 'easeOut' }}
        />
      ))}
      <motion.div
        className="fixed inset-0 bg-white"
        initial={{ opacity: 0 }}
        animate={{ opacity: [0, 0.95, 0] }}
        transition={{ duration: 0.45, delay: EXPLODE, times: [0, 0.15, 1] }}
      />

      {/* what the blast reveals */}
      <motion.div
        className="flex flex-col items-center"
        initial={{ scale: 0, rotate: -25, opacity: 0 }}
        animate={{ scale: [0, 1.35, 1], rotate: [-25, 6, 0], opacity: 1 }}
        transition={{ duration: 0.6, delay: EXPLODE + 0.15, ease: 'easeOut' }}
      >
        <motion.div
          className={`flex items-center justify-center rounded-full bg-[#d89e00] font-black text-white ${
            big ? 'size-56 text-8xl' : 'size-36 text-6xl'
          }`}
          animate={{ boxShadow: ['0 0 40px rgba(216,158,0,0.6)', '0 0 110px rgba(255,210,63,0.95)', '0 0 60px rgba(216,158,0,0.7)'] }}
          transition={{ duration: 1.2, delay: EXPLODE + 0.3, repeat: Infinity, repeatType: 'reverse' }}
        >
          2×
        </motion.div>
        <motion.p
          className={`mt-6 font-display font-black tracking-wide text-white ${big ? 'text-6xl' : 'text-3xl'}`}
          initial={{ y: 30, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.4, delay: EXPLODE + 0.45 }}
        >
          İKİQAT XAL!
        </motion.p>
      </motion.div>
    </div>
  );
}

/** The small badge that stays next to a double-points question. */
export function DoublePointsBadge() {
  return (
    <motion.span
      // darker gold than the bomb's 2× so the small white text stays readable
      className="inline-flex shrink-0 items-center rounded-full bg-[#a86f00] px-3 py-1 text-sm font-black text-white"
      initial={{ scale: 0.6, opacity: 0 }}
      animate={{ scale: [0.6, 1.12, 1], opacity: 1 }}
      transition={{ duration: 0.35, ease: EASE_OUT, opacity: { duration: DUR.pop } }}
    >
      2× xal
    </motion.span>
  );
}
