import { FlaskConical } from 'lucide-react';

/** The slim "Beta" strip at the top of every logged-in screen (family app,
 *  admin, teacher, partner, exam panel, quiz host, lesson rooms). Always shown,
 *  not dismissible, and in normal flow: shells put it above their own layout,
 *  and full-height screens subtract `--beta-h` (index.css). Not used on the
 *  public pages, the login pages or the public quiz player. */
export default function BetaBanner() {
  return (
    <div
      role="note"
      aria-label="Beta versiya"
      className="flex h-[var(--beta-h)] w-full shrink-0 items-center justify-center gap-2 overflow-hidden border-b border-border bg-surface-alt px-4 text-caption text-text-700"
    >
      <FlaskConical size={14} aria-hidden className="shrink-0 text-primary" />
      <p className="truncate">
        <span className="font-bold text-primary">Beta versiya</span>
        <span className="hidden min-[400px]:inline"> · SİMART pilot rejimdədir və hələ təkmilləşdirilir</span>
      </p>
    </div>
  );
}
