import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Eye, EyeOff } from 'lucide-react';
import LogoMark from './LogoMark';
import { EASE_OUT } from './ui/motion';

/** Shared two-panel shell for every pre-login/auth screen (login, signup,
 *  forgot/reset password) — a dark brand panel on desktop, stacked above the
 *  form on mobile. Replaces each page's own copy-pasted hero markup so the
 *  premium redesign's visual language (solid neutral panel, no gradients/
 *  decorative blobs) only needs to be defined once.
 *
 *  Below `lg` the panel is a compact header (logo, eyebrow, title) so the form
 *  starts above the fold on a phone; the description and stats show from
 *  `lg` up. This is the screen's only entrance animation: pages don't add a
 *  second, delayed one to their form. */
export default function AuthLayout({
  eyebrow,
  title,
  description,
  stats,
  children,
}: {
  eyebrow?: string;
  title: string;
  description: string;
  stats?: { number: string; label: string }[];
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh w-full flex-col bg-surface lg:flex-row">
      <section className="relative flex w-full flex-col justify-between overflow-hidden bg-primary px-6 py-6 sm:px-12 sm:py-8 lg:w-[42%] lg:px-16 lg:py-14">
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          className="relative z-10 flex items-center gap-3"
        >
          <LogoMark height={36} variant="dark" />
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.05, ease: EASE_OUT }}
          className="relative z-10 max-w-lg pt-5 sm:pt-8 lg:py-0"
        >
          {eyebrow && (
            <p className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3 py-1 text-caption font-bold uppercase tracking-[1.4px] text-white/70">
              {eyebrow}
            </p>
          )}
          <h1 className={`${eyebrow ? 'mt-3 lg:mt-5' : ''} font-display text-h2 font-semibold leading-[1.15] text-white lg:text-display lg:leading-[1.1]`}>
            {title}
          </h1>
          <p className="mt-5 hidden text-body-lg leading-relaxed text-white/70">{description}</p>
        </motion.div>

        {stats && (
          <div className="relative z-10 hidden flex-wrap gap-8 sm:gap-10 lg:flex">
            {stats.map((stat) => (
              <div key={stat.label}>
                <p className="font-display text-[26px] font-semibold tabular-nums text-white">{stat.number}</p>
                <p className="mt-0.5 text-body-sm text-white/60">{stat.label}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="flex w-full flex-1 items-start justify-center bg-surface px-6 py-8 sm:px-10 sm:py-12 lg:items-center">
        <div className="w-full max-w-md">{children}</div>
      </section>
    </div>
  );
}

/** The eye button inside a password field (the field needs `pr-12`). A 44px
 *  target with a name, and `aria-pressed` saying whether the password shows.
 *  `tone="dark"` is for the dark admin, partner and teacher login cards. */
export function PasswordToggle({
  shown,
  onToggle,
  tone = 'light',
}: {
  shown: boolean;
  onToggle: () => void;
  tone?: 'light' | 'dark';
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={shown ? 'Şifrəni gizlət' : 'Şifrəni göstər'}
      aria-pressed={shown}
      className={`absolute right-0.5 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-sm transition-colors ${
        tone === 'dark' ? 'text-white/50 hover:text-white/80' : 'text-text-400 hover:text-text-700'
      }`}
    >
      {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
    </button>
  );
}

/** The error box under an auth form. `role="alert"` so it is read out when a
 *  submit fails. */
export function AuthError({ error, tone = 'light' }: { error: string; tone?: 'light' | 'dark' }) {
  if (!error) return null;
  return (
    <motion.p
      role="alert"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: EASE_OUT }}
      className={
        tone === 'dark'
          ? 'rounded-xl bg-red-500/15 px-4 py-2.5 text-body-sm font-medium text-red-300'
          : 'mt-4 rounded-sm bg-error-tint px-4 py-2.5 text-body-sm font-medium text-error'
      }
    >
      {error}
    </motion.p>
  );
}
