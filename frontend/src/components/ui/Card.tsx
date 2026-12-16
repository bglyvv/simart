import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react';

// 'glass-light'/'glass-dark' were dead variants (defined, never used anywhere
// in a page) — dropped as part of the premium redesign rather than carried
// forward, since glassmorphism doesn't fit the minimal/flat direction.
type Variant = 'solid' | 'soft';

const VARIANT_CLASSES: Record<Variant, string> = {
  solid: 'bg-surface border border-border shadow-soft',
  soft: 'bg-surface-alt border border-border-soft',
};

/** Tailwind resolves two same-property utility classes on one element by
 *  their order in the *generated stylesheet*, not by their order in the
 *  className string — so a caller passing e.g. `className="bg-primary"` to
 *  override this card's own `bg-surface` is not reliably guaranteed to win.
 *  Stripping the variant's own bg-* utility whenever the caller supplies one
 *  avoids the conflict outright instead of depending on cascade order. */
function resolveVariantClass(variant: Variant, callerClassName: string): string {
  const base = VARIANT_CLASSES[variant];
  if (!/\bbg-\S+/.test(callerClassName)) return base;
  return base.replace(/\bbg-\S+/g, '').trim();
}

/** A surface. `interactive` makes the **whole card** a button: it only takes
 *  effect together with `onClick`, and then the card lifts 2px on hover,
 *  presses, is focusable, and works with Enter and Space. A card whose
 *  clickable thing is a button *inside* it should not be `interactive`
 *  (a card that lifts reads as clickable). Every other prop (`id`,
 *  `aria-*`, `onClick`, …) is passed through in both cases. */
export default function Card({
  children,
  className = '',
  padding = 'lg',
  variant = 'solid',
  interactive = false,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  padding?: 'lg' | 'md' | 'sm' | 'none';
  variant?: Variant;
  interactive?: boolean;
} & HTMLAttributes<HTMLDivElement>) {
  const pad = { lg: 'p-6 sm:p-8', md: 'p-5 sm:p-6', sm: 'p-4', none: '' }[padding];
  const variantClass = resolveVariantClass(variant, className);
  const { onClick, onKeyDown } = rest;

  if (interactive && onClick) {
    return (
      <div
        role="button"
        tabIndex={0}
        {...rest}
        onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
          onKeyDown?.(e);
          if (e.defaultPrevented || e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.currentTarget.click();
          }
        }}
        className={`focus-ring cursor-pointer rounded-md transition-[translate,scale,box-shadow] duration-150 ease-out hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.99] motion-reduce:translate-none motion-reduce:scale-100 ${pad} ${variantClass} ${className}`}
      >
        {children}
      </div>
    );
  }

  return (
    <div className={`rounded-md ${pad} ${variantClass} ${className}`} {...rest}>
      {children}
    </div>
  );
}
