/** Shared look for Input, Textarea (and hand-made fields that can't use
 *  them yet). Focus: the primary border plus a soft 3px ring (--ring), over
 *  140ms. `aria-invalid="true"` turns both red. Placeholders stay text-400. */
export type FieldVariant = 'default' | 'bold';
export type FieldSize = 'sm' | 'md';

export const FIELD_BASE =
  'bg-surface text-text-900 outline-none transition-[border-color,box-shadow] duration-[140ms] ease-out placeholder:text-text-400 focus:border-primary focus:shadow-[var(--ring)] aria-[invalid=true]:border-error aria-[invalid=true]:focus:shadow-[var(--ring-error)] disabled:cursor-not-allowed disabled:opacity-60';

/** default: 1px border, 10px radius (the original Input). bold: 2px border,
 *  20px radius, matching Select variant="bold" and the hand-written
 *  `rounded-xl border-2` fields across the pages. */
export const FIELD_VARIANT: Record<FieldVariant, string> = {
  default: 'rounded-sm border border-border',
  bold: 'rounded-xl border-2 border-border',
};

/** Input heights. sm = 44px with 14px text, md = 48px with 15px text. */
export const INPUT_SIZE: Record<FieldSize, string> = {
  sm: 'h-11 px-4 text-body-sm',
  md: 'h-12 px-4 text-body',
};

export const TEXTAREA_SIZE: Record<FieldSize, string> = {
  sm: 'px-4 py-2.5 text-body-sm',
  md: 'px-4 py-3 text-body',
};
