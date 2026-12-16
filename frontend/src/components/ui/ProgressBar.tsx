import { motion } from 'framer-motion';
import { EASE_OUT } from './motion';

type Tone = 'primary' | 'green' | 'blue' | 'sunset' | 'white-on-dark';

// Tone names are kept as-is (call sites unchanged); "blue"/"sunset" — which
// had no equivalent in the new neutral/sage/sand palette — collapse onto the
// sage/sand accents respectively rather than being removed, so no call site
// needs touching as part of this redesign pass.
const FILL_CLASSES: Record<Tone, string> = {
  primary: 'bg-primary',
  green: 'bg-success',
  blue: 'bg-sage',
  sunset: 'bg-sand',
  'white-on-dark': 'bg-white',
};

/** The fill is always full width and revealed with clip-path, so the bar
 *  never animates `width` (layout) and keeps its rounded end at any value.
 *  It shows the current value at once on mount (no replay from 0 on every
 *  visit) and animates only real changes, over 0.4s. */
export default function ProgressBar({
  percent,
  tone = 'primary',
  trackClassName = 'bg-border',
  heightClassName = 'h-2.5',
}: {
  percent: number;
  tone?: Tone;
  trackClassName?: string;
  heightClassName?: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className={`w-full overflow-hidden rounded-full ${heightClassName} ${trackClassName}`}
    >
      <motion.div
        className={`${heightClassName} w-full rounded-full ${FILL_CLASSES[tone]}`}
        initial={false}
        animate={{ clipPath: `inset(0 ${100 - clamped}% 0 0 round 9999px)` }}
        transition={{ duration: 0.4, ease: EASE_OUT }}
      />
    </div>
  );
}
