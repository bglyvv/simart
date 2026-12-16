/** A grey placeholder block with a soft pulse (static under reduced motion).
 *  Give it the final size (`h-24 w-full`, `h-4 w-32`) so the content that
 *  replaces it doesn't push the page around. Hidden from screen readers; put
 *  a `<LoadingState>` or `aria-busy` on the container for them. */
export default function Skeleton({
  className = '',
  rounded = 'rounded-sm',
}: {
  className?: string;
  /** Any rounded-* class; rounded-sm (10px) by default. */
  rounded?: string;
}) {
  return <div aria-hidden className={`animate-pulse bg-border-soft motion-reduce:animate-none ${rounded} ${className}`} />;
}
