import { Link } from 'react-router-dom';
import { ArrowLeft, House } from 'lucide-react';
import LogoMark from './LogoMark';

/** The way back to the public website (`/`) from the auth and staff login
 *  screens. A small pill: «Ana səhifə» with a house icon; on hover the
 *  arrow slides out to the left and the pill tints purple. The landing page
 *  is shown even when logged in, so it always goes to `/`.
 *  `tone="dark"` is for the purple/dark panels (brand panel, staff logins). */
export function HomeLink({ tone = 'light', className = '' }: { tone?: 'light' | 'dark'; className?: string }) {
  const palette =
    tone === 'dark'
      ? 'border-white/20 bg-white/10 text-white hover:border-white/35 hover:bg-white/18 focus-visible:outline-white'
      : 'border-border bg-surface text-text-700 shadow-sm hover:border-purple-200 hover:bg-purple-50 hover:text-primary';
  return (
    <Link
      to="/"
      aria-label="Ana səhifəyə qayıt"
      className={`group press focus-ring inline-flex min-h-10 items-center gap-1.5 rounded-full border py-1.5 pr-3.5 pl-2.5 text-body-sm font-semibold ${palette} ${className}`}
    >
      {/* The house gives way to a back arrow on hover; reduced motion swaps
          them without the slide. */}
      <span aria-hidden className="relative flex size-4 items-center justify-center overflow-hidden">
        <House
          size={16}
          className="absolute transition-[transform,opacity] duration-200 ease-out group-hover:translate-x-3 group-hover:opacity-0 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
        />
        <ArrowLeft
          size={16}
          className="absolute -translate-x-3 opacity-0 transition-[transform,opacity] duration-200 ease-out group-hover:translate-x-0 group-hover:opacity-100 motion-reduce:translate-x-0 motion-reduce:transition-none"
        />
      </span>
      Ana səhifə
    </Link>
  );
}

/** The SİMART wordmark as a link to the public website. Bare logo, no chip
 *  behind it (a hard project rule); only the keyboard focus ring shows. */
export function HomeLogoLink({ height, variant }: { height?: number; variant?: 'light' | 'dark' }) {
  return (
    <Link
      to="/"
      aria-label="Ana səhifəyə qayıt"
      className={`inline-block rounded-sm transition-opacity duration-150 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-4 ${
        variant === 'dark' ? 'focus-visible:outline-white' : 'focus-visible:outline-primary'
      }`}
    >
      <LogoMark height={height} variant={variant} />
    </Link>
  );
}
