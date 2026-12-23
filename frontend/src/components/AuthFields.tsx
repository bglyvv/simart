import { motion } from 'framer-motion';
import { Eye, EyeOff } from 'lucide-react';
import { EASE_OUT } from './ui/motion';

// Small pieces of the login forms, apart from AuthLayout so that a page
// without its art panel (the admin login) doesn't load the illustrations.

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
