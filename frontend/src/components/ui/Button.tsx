import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Loader2 } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'success' | 'outline' | 'white' | 'ghost' | 'danger';

// Premium redesign: primary (black/white solid), secondary (white/bordered)
// and ghost (text-only) are the spec's 3-tier button system; outline/white/
// success/danger are semantic variants layered on top for contexts the
// generic 3-tier system doesn't cover (confirmations, destructive actions,
// buttons on a dark/accent background). See new_design/DESIGN_SYSTEM.md §5.
const VARIANT_CLASSES: Record<Variant, string> = {
  primary: 'bg-primary text-white shadow-soft hover:brightness-95',
  secondary: 'bg-white text-text-900 border border-border hover:bg-surface-alt',
  success: 'bg-success text-white shadow-soft hover:brightness-95',
  outline: 'border border-border text-text-700 bg-transparent hover:bg-surface-alt',
  white: 'bg-white text-primary hover:bg-surface-alt',
  ghost: 'bg-transparent text-text-700 hover:bg-surface-alt',
  danger: 'bg-error text-white shadow-soft hover:brightness-95',
};

/** The app's button. Press feedback is CSS (`press`), hover is colour only.
 *  `type` is left to the caller (the browser default, "submit"), as before:
 *  pass `type="button"` on a button inside a form that shouldn't submit it.
 *
 *  `loading` disables the button, sets `aria-busy` and shows a spinner in
 *  place of the leading icon while **keeping the label**, so the button
 *  doesn't change width under the cursor. If the label must change, pass
 *  `loadingLabel`: both labels are laid over each other, so the button is as
 *  wide as the longer one in both states. */
export default function Button({
  variant = 'primary',
  size = 'md',
  full = false,
  loading = false,
  loadingLabel,
  children,
  className = '',
  disabled,
  ...rest
}: {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  full?: boolean;
  loading?: boolean;
  loadingLabel?: ReactNode;
  children: ReactNode;
  className?: string;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const sizeClass = {
    // h-11 = 44px, the spec's minimum touch target even for the "sm" size.
    sm: 'h-11 px-4 text-body-sm rounded-sm gap-1.5',
    md: 'h-13 px-6 text-body-lg rounded-sm gap-2',
    lg: 'h-15 px-8 text-lg rounded-sm gap-2.5',
  }[size];
  const gap = { sm: 'gap-1.5', md: 'gap-2', lg: 'gap-2.5' }[size];
  const iconSize = size === 'sm' ? 15 : 16;

  // The spinner takes the place of the leading icon (an <svg> right after
  // it is hidden), so a button with an icon keeps its exact width.
  const spinner = loading ? (
    <Loader2 size={iconSize} aria-hidden className="btn-spinner shrink-0 animate-spin motion-reduce:animate-none" />
  ) : null;

  return (
    <button
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`press focus-ring inline-flex items-center justify-center font-semibold whitespace-nowrap ${
        loading ? 'cursor-progress [&>.btn-spinner+svg]:hidden' : 'disabled:cursor-not-allowed disabled:opacity-50'
      } ${sizeClass} ${VARIANT_CLASSES[variant]} ${full ? 'w-full' : ''} ${className}`}
      {...rest}
    >
      {loadingLabel === undefined ? (
        <>
          {spinner}
          {children}
        </>
      ) : (
        <span className="grid">
          <span className={`col-start-1 row-start-1 inline-flex items-center justify-center ${gap} ${loading ? 'invisible' : ''}`}>
            {children}
          </span>
          <span
            aria-hidden={!loading}
            className={`col-start-1 row-start-1 inline-flex items-center justify-center ${gap} ${loading ? '' : 'invisible'}`}
          >
            <Loader2 size={iconSize} aria-hidden className="shrink-0 animate-spin motion-reduce:animate-none" />
            {loadingLabel}
          </span>
        </span>
      )}
    </button>
  );
}
