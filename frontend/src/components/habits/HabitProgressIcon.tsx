import { useEffect, useId, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion, useAnimate, useReducedMotion, type Transition } from 'framer-motion';
import { Icon } from '../../lib/icons';
import type { HabitAnimIcon } from '../../lib/habitsService';

/* Hand-made habit icons that fill up part by part. Every colour comes from
 * the theme's tokens, so they follow each theme (the illustrated one too).
 * The outline uses the theme's text colour; fills use the palette tokens. */

const OUTLINE = 'var(--color-text-700)';
const STROKE = 2.4;

function useSafeId(prefix: string) {
  return `${prefix}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

function useFillTransition(): Transition {
  const reduce = useReducedMotion();
  return reduce ? { duration: 0 } : { type: 'spring', stiffness: 140, damping: 20 };
}

/** A short celebratory pop when `full` turns true (not on first render). */
function usePop(full: boolean) {
  const [scope, animate] = useAnimate();
  const reduce = useReducedMotion();
  const prev = useRef(full);
  useEffect(() => {
    if (full && !prev.current && !reduce && scope.current) {
      animate(scope.current, { scale: [1, 1.2, 0.95, 1] }, { duration: 0.5, ease: 'easeOut' });
    }
    prev.current = full;
  }, [full, reduce, animate, scope]);
  return scope;
}

/** A rect that rises from `bottom` to `top` as `level` goes 0 → 1. */
function RisingFill({
  level,
  top,
  bottom,
  fill,
  x = 0,
  width = 48,
}: {
  level: number;
  top: number;
  bottom: number;
  fill: string;
  x?: number;
  width?: number;
}) {
  const t = useFillTransition();
  const y = bottom - level * (bottom - top);
  return <motion.rect x={x} width={width} height={48} fill={fill} initial={false} animate={{ y }} transition={t} />;
}

/** Four-point sparkle, popping in when it mounts (inside AnimatePresence). */
function Sparkle({ cx, cy, r, color, delay = 0 }: { cx: number; cy: number; r: number; color: string; delay?: number }) {
  const reduce = useReducedMotion();
  return (
    <motion.path
      d={`M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}Z`}
      fill={color}
      style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 14, delay }}
    />
  );
}

const DROP = 'M24 5C24 5 10 20.5 10 30a14 14 0 0 0 28 0C38 20.5 24 5 24 5Z';
function Droplet({ level }: { level: number }) {
  const clip = useSafeId('drop');
  const t = useFillTransition();
  const reduce = useReducedMotion();
  // The water's top edge: hidden below the drop at 0, above its tip at 1.
  const top = 46 - level * 43;
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={DROP} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={DROP} fill="var(--color-blue-100)" />
        <motion.g initial={false} animate={{ y: top }} transition={t}>
          <motion.path
            d="M-48 0q6-3 12 0t12 0t12 0t12 0t12 0t12 0t12 0t12 0t12 0t12 0t12 0t12 0V48H-48Z"
            fill="var(--color-blue-500)"
            animate={reduce || level <= 0 ? { x: 0 } : { x: [0, 24] }}
            transition={reduce ? { duration: 0 } : { duration: 1.6, repeat: Infinity, ease: 'linear' }}
          />
        </motion.g>
        <ellipse cx="18" cy="30" rx="2.2" ry="4.5" fill="white" opacity="0.55" />
      </g>
      <path d={DROP} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
    </>
  );
}

const TOOTH =
  'M14 8c-4 0-7 3.5-7 9 0 6 3 9 4.5 14.5C13 38 14 42 16.5 42c3 0 3-9 7.5-9s4.5 9 7.5 9c2.5 0 3.5-4 5-10.5C38 26 41 23 41 17c0-5.5-3-9-7-9-4 0-6 2-10 2s-6-2-10-2Z';
function Tooth({ level }: { level: number }) {
  const clip = useSafeId('tooth');
  const t = useFillTransition();
  const left = Math.min(1, level * 2);
  const right = Math.max(0, Math.min(1, level * 2 - 1));
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={TOOTH} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={TOOTH} fill="var(--color-surface-alt)" />
        <motion.rect x="0" y="0" width="24" height="48" fill="var(--color-teal-500)" initial={false} animate={{ opacity: left * 0.85 }} transition={t} />
        <motion.rect x="24" y="0" width="24" height="48" fill="var(--color-teal-500)" initial={false} animate={{ opacity: right * 0.85 }} transition={t} />
      </g>
      <path d={TOOTH} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <AnimatePresence initial={false}>
        {left >= 1 && <Sparkle key="l" cx={15} cy={17} r={4.5} color="var(--color-amber-500)" />}
        {right >= 1 && <Sparkle key="r" cx={33} cy={17} r={4.5} color="var(--color-amber-500)" delay={0.05} />}
      </AnimatePresence>
    </>
  );
}

const APPLE =
  'M24 14c-3-3-8-4-12-1-5 4-5 12-2 19 2.6 6 6.5 11 10 11 1.7 0 2.5-1 4-1s2.3 1 4 1c3.5 0 7.4-5 10-11 3-7 3-15-2-19-4-3-9-2-12 1Z';
function Apple({ level, segments }: { level: number; segments: number }) {
  const clip = useSafeId('apple');
  const top = 11;
  const bottom = 43;
  const lines = segments > 1 ? Array.from({ length: segments - 1 }, (_, i) => bottom - ((i + 1) * (bottom - top)) / segments) : [];
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={APPLE} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={APPLE} fill="var(--color-coral-50)" />
        <RisingFill level={level} top={top} bottom={bottom} fill="var(--color-coral-500)" />
        {lines.map((y) => (
          <line key={y} x1="0" x2="48" y1={y} y2={y} stroke="white" strokeOpacity="0.6" strokeWidth="1.2" />
        ))}
      </g>
      <path d={APPLE} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <path d="M24 14c0-4 1.5-7 4-9" fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinecap="round" />
      <path d="M27 9c3-3 7-3 9-1-2 3-6 4-9 1Z" fill="var(--color-green-500)" />
    </>
  );
}

function Run({ level }: { level: number }) {
  const clip = useSafeId('run');
  return (
    <>
      <g fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round">
        <circle cx="19" cy="9" r="3.6" fill="var(--color-amber-100)" />
        <path d="M18 14l-3 11" />
        <path d="M8 18l6-3 5 4 5 1" />
        <path d="M15 25l-5 7H5" />
        <path d="M15 25l6 6-1 9" />
      </g>
      <defs>
        <clipPath id={clip}>
          <rect x="32" y="6" width="10" height="36" rx="5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect x="32" y="6" width="10" height="36" fill="var(--color-green-100)" />
        <RisingFill level={level} top={6} bottom={42} x={32} width={10} fill="var(--color-green-500)" />
      </g>
      <rect x="32" y="6" width="10" height="36" rx="5" fill="none" stroke={OUTLINE} strokeWidth={STROKE} />
      <path d="M38 17l-3 6h4l-3 6" fill="none" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity={level > 0.5 ? 1 : 0} />
    </>
  );
}

const BACKPACK_ITEMS: { key: string; node: ReactNode }[] = [
  { key: 'book', node: <rect x="10" y="3" width="11" height="16" rx="1.5" fill="var(--color-blue-500)" transform="rotate(-12 15 11)" /> },
  { key: 'pencil', node: <rect x="21.5" y="0" width="5.5" height="18" rx="2" fill="var(--color-amber-500)" /> },
  { key: 'ball', node: <circle cx="34" cy="9" r="6" fill="var(--color-coral-500)" /> },
];
function Backpack({ level }: { level: number }) {
  const reduce = useReducedMotion();
  const shown = Math.round(level * BACKPACK_ITEMS.length);
  return (
    <>
      <AnimatePresence initial={false}>
        {BACKPACK_ITEMS.slice(0, shown).map((item) => (
          <motion.g
            key={item.key}
            initial={{ y: -14, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -14, opacity: 0 }}
            transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 320, damping: 16 }}
          >
            {item.node}
          </motion.g>
        ))}
      </AnimatePresence>
      <path d="M18 14v-3a6 6 0 0 1 12 0v3" fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinecap="round" />
      <rect x="9" y="14" width="30" height="29" rx="7" fill="var(--color-purple-100)" stroke={OUTLINE} strokeWidth={STROKE} />
      <rect x="15" y="29" width="18" height="9" rx="3" fill="var(--color-purple-200)" stroke={OUTLINE} strokeWidth={STROKE - 0.6} />
    </>
  );
}

const MOON = 'M30 7a17 17 0 1 0 11 27A14 14 0 0 1 30 7Z';
function Moon({ level }: { level: number }) {
  const clip = useSafeId('moon');
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={MOON} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={MOON} fill="var(--color-amber-50)" />
        <RisingFill level={level} top={6} bottom={44} fill="var(--color-amber-500)" />
      </g>
      <path d={MOON} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <AnimatePresence initial={false}>
        {level >= 1 && <Sparkle key="a" cx={39} cy={9} r={6} color="var(--color-amber-500)" />}
        {level >= 1 && <Sparkle key="b" cx={33} cy={21} r={4} color="var(--color-amber-500)" delay={0.08} />}
        {level >= 1 && <Sparkle key="c" cx={44} cy={22} r={3} color="var(--color-amber-500)" delay={0.16} />}
      </AnimatePresence>
    </>
  );
}

function Toybox({ level }: { level: number }) {
  const clip = useSafeId('toy');
  const t = useFillTransition();
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <rect x="8" y="22" width="32" height="20" rx="3" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect x="8" y="22" width="32" height="20" fill="var(--color-blue-50)" />
        <RisingFill level={level} top={18} bottom={42} fill="var(--color-blue-400)" />
        <circle cx="16" cy="40" r="5" fill="var(--color-coral-500)" opacity={level > 0 ? 1 : 0} />
        <rect x="24" y="33" width="9" height="9" rx="1.5" fill="var(--color-amber-500)" opacity={level > 0.5 ? 1 : 0} />
      </g>
      <rect x="8" y="22" width="32" height="20" rx="3" fill="none" stroke={OUTLINE} strokeWidth={STROKE} />
      {/* The lid hinges on its right end and closes when the box is full. */}
      <motion.rect
        x="6"
        y="16"
        width="36"
        height="6"
        rx="2"
        fill="var(--color-purple-400)"
        stroke={OUTLINE}
        strokeWidth={STROKE}
        style={{ transformBox: 'fill-box', originX: 1, originY: 1 }}
        initial={false}
        animate={{ rotate: level >= 1 ? 0 : 32 }}
        transition={t}
      />
    </>
  );
}

function Screen({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <rect x="5" y="7" width="38" height="27" rx="4" fill="var(--color-surface-alt)" stroke={OUTLINE} strokeWidth={STROKE} />
      <path d="M24 34v7M17 42h14" fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinecap="round" />
      <circle cx="24" cy="20.5" r="8" fill="none" stroke="var(--color-border)" strokeWidth="3.2" />
      <motion.circle
        cx="24"
        cy="20.5"
        r="8"
        fill="none"
        stroke="var(--color-blue-500)"
        strokeWidth="3.2"
        strokeLinecap="round"
        transform="rotate(-90 24 20.5)"
        initial={false}
        animate={{ pathLength: level, opacity: level > 0 ? 1 : 0 }}
        transition={t}
      />
      <path d="M24 16.5v4l2.5 1.5" fill="none" stroke={OUTLINE} strokeWidth="1.8" strokeLinecap="round" />
    </>
  );
}

/* ---- The learning and social habits' icons: each plays one fill from
 * empty to full when ticked (their habits have a single part), and goes
 * back when un-ticked. They take any level, like the ones above. ---- */

/** Pops its children in (scale from 0) once `show` is true, after `delay`. */
function PopIn({ show, delay = 0, children }: { show: boolean; delay?: number; children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.g
          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0, opacity: 0 }}
          transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 16, delay }}
        >
          {children}
        </motion.g>
      )}
    </AnimatePresence>
  );
}

/** How many of `n` items are lit at `level`, and the stagger for item i. */
const litCount = (level: number, n: number) => Math.round(level * n);
const stagger = (i: number) => i * 0.1;

const BOOK_L = 'M24 13C19 9.5 12 8.5 6 9.5v27c6-1 13 0 18 3.5Z';
const BOOK_R = 'M24 13c5-3.5 12-4.5 18-3.5v27c-6-1-13 0-18 3.5Z';
function Book({ level }: { level: number }) {
  const clip = useSafeId('book');
  const t = useFillTransition();
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={BOOK_L} />
          <path d={BOOK_R} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect x="0" y="0" width="48" height="48" fill="var(--color-surface-alt)" />
        <RisingFill level={level} top={6} bottom={42} fill="var(--color-blue-400)" />
        <motion.g initial={false} animate={{ opacity: level }} transition={t} stroke="white" strokeWidth="1.6" strokeLinecap="round">
          <path d="M10 16h9M10 21h9M10 26h7M29 16h9M29 21h9M29 26h7" />
        </motion.g>
      </g>
      <path d={BOOK_L} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <path d={BOOK_R} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
    </>
  );
}

function Clock({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <circle cx="24" cy="24" r="17" fill="var(--color-surface-alt)" stroke={OUTLINE} strokeWidth={STROKE} />
      <motion.circle
        cx="24"
        cy="24"
        r="13"
        fill="none"
        stroke="var(--color-purple-400)"
        strokeWidth="4"
        strokeLinecap="round"
        transform="rotate(-90 24 24)"
        initial={false}
        animate={{ pathLength: level, opacity: level > 0 ? 0.55 : 0 }}
        transition={t}
      />
      <motion.path
        d="M24 24v-11"
        stroke={OUTLINE}
        strokeWidth={STROKE}
        strokeLinecap="round"
        style={{ transformOrigin: '24px 24px' }}
        initial={false}
        animate={{ rotate: level * 360 }}
        transition={t}
      />
      <motion.path
        d="M24 24v-7"
        stroke="var(--color-purple-600)"
        strokeWidth={STROKE + 0.4}
        strokeLinecap="round"
        style={{ transformOrigin: '24px 24px' }}
        initial={false}
        animate={{ rotate: 90 * level }}
        transition={t}
      />
      <circle cx="24" cy="24" r="2" fill={OUTLINE} />
    </>
  );
}

function Checklist({ level }: { level: number }) {
  const lit = litCount(level, 3);
  const reduce = useReducedMotion();
  return (
    <>
      <rect x="10" y="8" width="28" height="35" rx="4" fill="var(--color-surface-alt)" stroke={OUTLINE} strokeWidth={STROKE} />
      <rect x="18" y="5" width="12" height="6" rx="2" fill="var(--color-purple-200)" stroke={OUTLINE} strokeWidth={STROKE - 0.6} />
      {[0, 1, 2].map((i) => {
        const y = 18 + i * 8.5;
        const on = i < lit;
        return (
          <g key={i}>
            <rect x="14" y={y - 3} width="6" height="6" rx="1.5" fill={on ? 'var(--color-green-500)' : 'var(--color-surface)'} stroke={OUTLINE} strokeWidth="1.4" />
            <motion.path
              d={`M15.3 ${y}l1.5 1.6 2.6-3`}
              fill="none"
              stroke="white"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={false}
              animate={{ pathLength: on ? 1 : 0, opacity: on ? 1 : 0 }}
              transition={reduce ? { duration: 0 } : { duration: 0.25, delay: on ? stagger(i) : 0 }}
            />
            <path d={`M23 ${y}h11`} stroke={on ? 'var(--color-text-400)' : OUTLINE} strokeWidth="2" strokeLinecap="round" />
          </g>
        );
      })}
    </>
  );
}

function Magnifier({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <path d="M29 29l11 11" stroke={OUTLINE} strokeWidth={STROKE + 2.2} strokeLinecap="round" />
      <circle cx="21" cy="21" r="13" fill="var(--color-surface-alt)" />
      <motion.circle cx="21" cy="21" r="13" fill="var(--color-amber-500)" initial={false} animate={{ opacity: level * 0.75 }} transition={t} />
      <path d="M14 17a8 8 0 0 1 6-5" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" opacity="0.8" />
      <circle cx="21" cy="21" r="13" fill="none" stroke={OUTLINE} strokeWidth={STROKE} />
      <AnimatePresence initial={false}>
        {level >= 1 && <Sparkle key="s" cx={38} cy={9} r={5} color="var(--color-amber-500)" delay={0.1} />}
      </AnimatePresence>
    </>
  );
}

const BUBBLE = 'M10 9h28a5 5 0 0 1 5 5v15a5 5 0 0 1-5 5H22l-8 7v-7h-4a5 5 0 0 1-5-5V14a5 5 0 0 1 5-5Z';
function Speech({ level }: { level: number }) {
  const lit = litCount(level, 3);
  const t = useFillTransition();
  return (
    <>
      <path d={BUBBLE} fill="var(--color-surface-alt)" />
      <motion.path d={BUBBLE} fill="var(--color-teal-100)" initial={false} animate={{ opacity: level }} transition={t} />
      <path d={BUBBLE} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      {[0, 1, 2].map((i) => (
        <PopIn key={i} show={i < lit} delay={stagger(i)}>
          <circle cx={15 + i * 9} cy="21.5" r="3" fill="var(--color-teal-500)" />
        </PopIn>
      ))}
    </>
  );
}

const QMARK = 'M18 17a6 6 0 1 1 9 5.2c-2 1.2-3 2.4-3 4.8v1.5';
function Question({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <motion.circle cx="24" cy="24" r="19" fill="var(--color-amber-100)" initial={false} animate={{ opacity: 0.35 + level * 0.65 }} transition={t} />
      <motion.circle cx="24" cy="24" r="19" fill="var(--color-amber-500)" initial={false} animate={{ opacity: level * 0.3 }} transition={t} />
      <circle cx="24" cy="24" r="19" fill="none" stroke={OUTLINE} strokeWidth={STROKE} />
      <path d={QMARK} fill="none" stroke={OUTLINE} strokeWidth={STROKE + 1.2} strokeLinecap="round" />
      <motion.path
        d={QMARK}
        fill="none"
        stroke="var(--color-amber-600)"
        strokeWidth={STROKE + 1.2}
        strokeLinecap="round"
        initial={false}
        animate={{ pathLength: level, opacity: level > 0 ? 1 : 0 }}
        transition={t}
      />
      <circle cx="24" cy="35" r="2.2" fill={level >= 1 ? 'var(--color-amber-600)' : OUTLINE} />
    </>
  );
}

const PIECE = 'M16 20h5a3.5 3.5 0 1 1 6 0h5v13H16Z';
function Puzzle({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <rect x="7" y="9" width="34" height="32" rx="5" fill="var(--color-purple-100)" stroke={OUTLINE} strokeWidth={STROKE} />
      <path d={PIECE} fill="var(--color-surface)" stroke={OUTLINE} strokeWidth="1.4" strokeDasharray="2.5 2.5" />
      <motion.path
        d={PIECE}
        fill="var(--color-green-500)"
        stroke={OUTLINE}
        strokeWidth={STROKE - 0.4}
        strokeLinejoin="round"
        style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        initial={false}
        animate={{ x: (1 - level) * 12, y: (1 - level) * -14, rotate: (1 - level) * 25, opacity: 0.35 + level * 0.65 }}
        transition={t}
      />
    </>
  );
}

const BULB = 'M24 6a12 12 0 0 0-7 21.8V32h14v-4.2A12 12 0 0 0 24 6Z';
function Bulb({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <motion.g initial={false} animate={{ opacity: level >= 1 ? 1 : 0 }} transition={t} stroke="var(--color-amber-500)" strokeWidth="2.4" strokeLinecap="round">
        <path d="M24 1.5v-0.5M8 8l-2-2M40 8l2-2M4 19H2M44 19h2" />
      </motion.g>
      <path d={BULB} fill="var(--color-surface-alt)" />
      <motion.path d={BULB} fill="var(--color-amber-500)" initial={false} animate={{ opacity: level }} transition={t} />
      <path d="M21 22l3 4 3-4" fill="none" stroke={level > 0.5 ? 'white' : OUTLINE} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d={BULB} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <path d="M18 36h12M19 40h10" stroke={OUTLINE} strokeWidth={STROKE} strokeLinecap="round" />
    </>
  );
}

const HEART = 'M24 41S6 30 6 17.5A9.5 9.5 0 0 1 24 13a9.5 9.5 0 0 1 18 4.5C42 30 24 41 24 41Z';
function Heart({ level }: { level: number }) {
  const clip = useSafeId('heart');
  return (
    <>
      <defs>
        <clipPath id={clip}>
          <path d={HEART} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path d={HEART} fill="var(--color-coral-50)" />
        <RisingFill level={level} top={8} bottom={42} fill="var(--color-coral-500)" />
        <ellipse cx="14" cy="19" rx="2.5" ry="3.5" fill="white" opacity="0.5" />
      </g>
      <path d={HEART} fill="none" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
    </>
  );
}

function Hands({ level }: { level: number }) {
  const t = useFillTransition();
  const gap = (1 - level) * 7;
  return (
    <>
      <motion.g initial={false} animate={{ x: -gap }} transition={t}>
        <rect x="1" y="24" width="8" height="12" rx="2" fill="var(--color-blue-400)" stroke={OUTLINE} strokeWidth={STROKE - 0.6} />
        <path d="M9 24h9a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5H9Z" fill="var(--color-amber-100)" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
        <path d="M14 24l3-5a2 2 0 0 1 3.4 2L19 24" fill="var(--color-amber-100)" stroke={OUTLINE} strokeWidth={STROKE - 0.4} strokeLinejoin="round" />
      </motion.g>
      <motion.g initial={false} animate={{ x: gap }} transition={t}>
        <rect x="39" y="24" width="8" height="12" rx="2" fill="var(--color-purple-400)" stroke={OUTLINE} strokeWidth={STROKE - 0.6} />
        <path d="M39 24h-9a5 5 0 0 0-5 5v2a5 5 0 0 0 5 5h9Z" fill="var(--color-amber-100)" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
        <path d="M34 24l-3-5a2 2 0 0 0-3.4 2L29 24" fill="var(--color-amber-100)" stroke={OUTLINE} strokeWidth={STROKE - 0.4} strokeLinejoin="round" />
      </motion.g>
      <PopIn show={level >= 1} delay={0.15}>
        <path d="M24 15s-6-3.6-6-7.6A3.2 3.2 0 0 1 24 6a3.2 3.2 0 0 1 6 1.4C30 11.4 24 15 24 15Z" fill="var(--color-coral-500)" />
      </PopIn>
    </>
  );
}

function Gift({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <PopIn show={level >= 1} delay={0.15}>
        <path d="M24 4l1.8 4.6L30.5 9l-3.7 3 1.3 4.8L24 14.2l-4.1 2.6 1.3-4.8-3.7-3 4.7-.4Z" fill="var(--color-amber-500)" />
      </PopIn>
      <rect x="9" y="23" width="30" height="19" rx="2.5" fill="var(--color-purple-400)" stroke={OUTLINE} strokeWidth={STROKE} />
      <rect x="21.5" y="23" width="5" height="19" fill="var(--color-amber-500)" />
      <motion.g
        style={{ transformBox: 'fill-box', originX: 0, originY: 1 }}
        initial={false}
        animate={{ y: level * -6, rotate: level * -22 }}
        transition={t}
      >
        <rect x="7" y="16" width="34" height="7" rx="2" fill="var(--color-purple-500)" stroke={OUTLINE} strokeWidth={STROKE} />
        <rect x="21.5" y="16" width="5" height="7" fill="var(--color-amber-500)" />
        <path d="M24 16c-3-5-9-5-8-1 1 2 5 1 8 1Zm0 0c3-5 9-5 8-1-1 2-5 1-8 1Z" fill="var(--color-amber-500)" stroke={OUTLINE} strokeWidth="1.4" strokeLinejoin="round" />
      </motion.g>
    </>
  );
}

function Ball({ level }: { level: number }) {
  const clip = useSafeId('ball');
  const [scope, animate] = useAnimate();
  const reduce = useReducedMotion();
  const prev = useRef(level >= 1);
  useEffect(() => {
    const full = level >= 1;
    if (full && !prev.current && !reduce && scope.current) {
      animate(scope.current, { y: [0, -12, 0, -5, 0] }, { duration: 0.8, ease: 'easeOut' });
    }
    prev.current = full;
  }, [level, reduce, animate, scope]);
  return (
    <>
      <ellipse cx="24" cy="43" rx="10" ry="2" fill="var(--color-border)" />
      <motion.g ref={scope}>
        <defs>
          <clipPath id={clip}>
            <circle cx="24" cy="25" r="14" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clip})`}>
          <circle cx="24" cy="25" r="14" fill="var(--color-surface-alt)" />
          <RisingFill level={level} top={11} bottom={39} fill="var(--color-coral-500)" />
          <path d="M10 25c6-3 22-3 28 0M24 11c-4 5-4 23 0 28" fill="none" stroke="white" strokeWidth="2" opacity="0.8" />
        </g>
        <circle cx="24" cy="25" r="14" fill="none" stroke={OUTLINE} strokeWidth={STROKE} />
      </motion.g>
    </>
  );
}

const PALETTE = 'M24 6C13 6 5 13.5 5 23c0 8.5 6.5 15 14 15 3 0 4-2 3-4.5S22 29 26 29h6c6 0 11-3.5 11-9C43 11.5 34.5 6 24 6Z';
const PAINTS = [
  { cx: 15, cy: 17, color: 'var(--color-coral-500)' },
  { cx: 24, cy: 13, color: 'var(--color-amber-500)' },
  { cx: 33, cy: 16, color: 'var(--color-green-500)' },
  { cx: 13, cy: 27, color: 'var(--color-blue-500)' },
];
function Palette({ level }: { level: number }) {
  const lit = litCount(level, PAINTS.length);
  return (
    <>
      <path d={PALETTE} fill="var(--color-amber-50)" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      {PAINTS.map((p, i) => (
        <g key={i}>
          <circle cx={p.cx} cy={p.cy} r="3.6" fill="none" stroke="var(--color-border)" strokeWidth="1.4" />
          <PopIn show={i < lit} delay={stagger(i)}>
            <circle cx={p.cx} cy={p.cy} r="3.8" fill={p.color} />
          </PopIn>
        </g>
      ))}
    </>
  );
}

function Leaf({ level }: { level: number }) {
  const t = useFillTransition();
  return (
    <>
      <path d="M15 34h18l-2.5 9h-13Z" fill="var(--color-coral-500)" stroke={OUTLINE} strokeWidth={STROKE} strokeLinejoin="round" />
      <motion.path
        d="M24 34V12"
        stroke="var(--color-green-600)"
        strokeWidth={STROKE + 0.4}
        strokeLinecap="round"
        initial={false}
        animate={{ pathLength: 0.25 + level * 0.75 }}
        transition={t}
      />
      <motion.path
        d="M24 26c-2-6-8-8-13-7 1 6 6 9 13 7Z"
        fill="var(--color-green-500)"
        stroke={OUTLINE}
        strokeWidth="1.6"
        strokeLinejoin="round"
        style={{ transformBox: 'fill-box', originX: 1, originY: 1 }}
        initial={false}
        animate={{ scale: Math.min(1, level * 1.6) }}
        transition={t}
      />
      <motion.path
        d="M24 19c2-6 8-9 13-8-1 6-6 10-13 8Z"
        fill="var(--color-green-500)"
        stroke={OUTLINE}
        strokeWidth="1.6"
        strokeLinejoin="round"
        style={{ transformBox: 'fill-box', originX: 0, originY: 1 }}
        initial={false}
        animate={{ scale: Math.max(0, level * 1.6 - 0.6) }}
        transition={t}
      />
    </>
  );
}

function Dice({ level }: { level: number }) {
  const t = useFillTransition();
  const rest = 1 - level;
  return (
    <>
      <motion.g
        style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        initial={false}
        animate={{ rotate: rest * -140, x: rest * -5, y: rest * -6 }}
        transition={t}
      >
        <rect x="5" y="12" width="20" height="20" rx="4" fill="var(--color-surface)" stroke={OUTLINE} strokeWidth={STROKE} />
        <motion.g initial={false} animate={{ opacity: level }} transition={t} fill="var(--color-coral-500)">
          <circle cx="10.5" cy="17.5" r="2" />
          <circle cx="15" cy="22" r="2" />
          <circle cx="19.5" cy="26.5" r="2" />
        </motion.g>
      </motion.g>
      <motion.g
        style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        initial={false}
        animate={{ rotate: rest * 160, x: rest * 6, y: rest * -9 }}
        transition={t}
      >
        <rect x="24" y="22" width="18" height="18" rx="4" fill="var(--color-purple-400)" stroke={OUTLINE} strokeWidth={STROKE} />
        <motion.g initial={false} animate={{ opacity: level }} transition={t} fill="white">
          <circle cx="29" cy="27" r="1.9" />
          <circle cx="37" cy="27" r="1.9" />
          <circle cx="29" cy="35" r="1.9" />
          <circle cx="37" cy="35" r="1.9" />
        </motion.g>
      </motion.g>
    </>
  );
}

/** An animated habit icon at a fill level from 0 to 1. Each new level
 *  animates in; reaching full plays a short pop. Reduced motion jumps
 *  straight to the end state. `segments` (the habit's part count) draws the
 *  apple's bands. Decorative: give the row its own text. */
export default function HabitProgressIcon({
  icon,
  level,
  segments = 1,
  size = 32,
}: {
  icon: HabitAnimIcon;
  level: number;
  segments?: number;
  size?: number;
}) {
  const l = Math.max(0, Math.min(1, level));
  const scope = usePop(l >= 1);
  return (
    <motion.svg ref={scope} viewBox="0 0 48 48" width={size} height={size} aria-hidden focusable="false" className="overflow-visible">
      {icon === 'droplet' && <Droplet level={l} />}
      {icon === 'tooth' && <Tooth level={l} />}
      {icon === 'apple' && <Apple level={l} segments={segments} />}
      {icon === 'run' && <Run level={l} />}
      {icon === 'backpack' && <Backpack level={l} />}
      {icon === 'moon' && <Moon level={l} />}
      {icon === 'toybox' && <Toybox level={l} />}
      {icon === 'screen' && <Screen level={l} />}
      {icon === 'book' && <Book level={l} />}
      {icon === 'clock' && <Clock level={l} />}
      {icon === 'checklist' && <Checklist level={l} />}
      {icon === 'magnifier' && <Magnifier level={l} />}
      {icon === 'speech' && <Speech level={l} />}
      {icon === 'question' && <Question level={l} />}
      {icon === 'puzzle' && <Puzzle level={l} />}
      {icon === 'bulb' && <Bulb level={l} />}
      {icon === 'heart' && <Heart level={l} />}
      {icon === 'hands' && <Hands level={l} />}
      {icon === 'gift' && <Gift level={l} />}
      {icon === 'ball' && <Ball level={l} />}
      {icon === 'palette' && <Palette level={l} />}
      {icon === 'leaf' && <Leaf level={l} />}
      {icon === 'dice' && <Dice level={l} />}
    </motion.svg>
  );
}

/** The one-shot fill for a habit without its own animated icon: the category
 *  icon (react-icons) is revealed from the bottom when the habit is ticked,
 *  and drains back when it's un-ticked. No animation on first render. */
export function HabitFillIcon({
  icon,
  filled,
  size = 24,
  className = '',
}: {
  icon: string;
  filled: boolean;
  size?: number;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const scope = usePop(filled);
  return (
    <motion.span ref={scope} aria-hidden className={`relative inline-flex ${className}`} style={{ width: size, height: size }}>
      <span className="absolute inset-0 opacity-30">
        <Icon name={icon} size={size} />
      </span>
      <motion.span
        className="absolute inset-0"
        initial={false}
        animate={{ clipPath: filled ? 'inset(0% 0% 0% 0%)' : 'inset(100% 0% 0% 0%)' }}
        transition={reduce ? { duration: 0 } : { duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
      >
        <Icon name={icon} size={size} />
      </motion.span>
    </motion.span>
  );
}
