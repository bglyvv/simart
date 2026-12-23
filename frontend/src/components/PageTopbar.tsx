import type { ReactNode } from 'react';
import { Menu } from 'lucide-react';

export interface PageTopbarProps {
  title: string;
  subtitle: string;
  actions?: ReactNode;
  onMenuClick?: () => void;
}

/** The page header itself, with nothing of the family app in it: the admin
 *  pages use it directly. `Topbar` is this plus the family's guide button. */
export default function PageTopbar({ title, subtitle, actions, onMenuClick }: PageTopbarProps) {
  return (
    <header data-guide-topbar className="th-topbar sticky top-0 z-20 flex min-h-[76px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/90 px-4 py-3 backdrop-blur sm:px-8">
      <div className="flex min-w-0 items-center gap-3">
        {onMenuClick && (
          <button
            onClick={onMenuClick}
            aria-label="Menyunu aç"
            type="button"
            className="press focus-ring flex size-11 shrink-0 items-center justify-center rounded-xl border border-border text-text-700 hover:bg-surface-alt md:hidden"
          >
            <Menu size={19} />
          </button>
        )}
        <div className="min-w-0">
          <h1 className="th-topbar-title truncate font-display text-h3 font-semibold text-text-900">{title}</h1>
          <p className="truncate text-body-sm text-text-500">{subtitle}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
        {actions}
      </div>
    </header>
  );
}

/** The round initials badge. Hidden from screen readers while empty. */
export function InitialsBadge({ initials }: { initials: string }) {
  const shown = initials.toLocaleUpperCase('az');
  return (
    <div
      aria-hidden={!shown}
      className="flex size-11 items-center justify-center rounded-full bg-primary font-display text-body-sm font-bold text-white"
    >
      {shown}
    </div>
  );
}
