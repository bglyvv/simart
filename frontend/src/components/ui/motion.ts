/** Framer-motion twins of the CSS motion tokens in index.css (A2). Use these
 *  instead of framer's default easings or one-off durations, so CSS and JS
 *  motion share one curve per job. Durations are in seconds (framer's unit). */

/** Enter, press, most UI: a strong ease-out. CSS: var(--ease-out). */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
/** Something travelling across the screen. CSS: var(--ease-in-out). */
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;
/** Drawers and sheets. CSS: var(--ease-drawer). */
export const EASE_DRAWER = [0.32, 0.72, 0, 1] as const;

export const DUR = {
  press: 0.16,
  hover: 0.15,
  pop: 0.2,
  modal: 0.22,
  exit: 0.15,
} as const;

/** A drawer's panel: a spring with no bounce, so it can turn around mid-way. */
export const DRAWER_SPRING = { type: 'spring', duration: 0.35, bounce: 0 } as const;
