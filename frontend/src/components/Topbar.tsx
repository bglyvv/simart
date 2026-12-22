import type { ReactNode } from 'react';
import { Menu, Bell } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useActivityStore } from '../store/useActivityStore';
import { useActiveChild, useAppStore, useIsParentSession } from '../store/useAppStore';
import { initialsOf } from './ui/initials';
import GuideButton from './guide/GuideButton';

export default function Topbar({
  title,
  subtitle,
  actions,
  onMenuClick,
}: {
  title: string;
  subtitle: string;
  actions?: ReactNode;
  onMenuClick?: () => void;
}) {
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
        <GuideButton />
        {actions}
      </div>
    </header>
  );
}

/** The round initials badge in the Topbar. Pass `initials` for a fixed
 *  value (the admin's "AD"); otherwise it shows the real person: the parent
 *  in a parent session, else the active child. Never sample initials. */
export function AvatarButton({ initials }: { initials?: string }) {
  const isParent = useIsParentSession();
  const parentName = useAppStore((s) => s.parent?.name);
  const childName = useActiveChild()?.name;
  const shown = (initials ?? initialsOf(isParent ? parentName : (childName ?? parentName))).toLocaleUpperCase('az');
  return (
    <div
      aria-hidden={!shown}
      className="flex size-11 items-center justify-center rounded-full bg-primary font-display text-body-sm font-bold text-white"
    >
      {shown}
    </div>
  );
}

/** A round icon button for the Topbar. Icon-only, so give it `label`
 *  (its accessible name, e.g. "Tənzimləmələr"). */
export function IconButton({
  children,
  onClick,
  label,
  'aria-label': ariaLabel,
}: {
  children: ReactNode;
  onClick?: () => void;
  label?: string;
  'aria-label'?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label ?? ariaLabel}
      className="press focus-ring flex size-11 items-center justify-center rounded-full border border-border bg-bg text-base hover:bg-border-soft"
    >
      {children}
    </button>
  );
}

/** The shared bell button every reference mockup's topbar carries, with a
 * real unread indicator (not decorative) — see useActivityStore's own
 * lastSeenAt/entries, the same data NotificationsPage itself reads. */
export function NotificationBell() {
  const navigate = useNavigate();
  const hasUnread = useActivityStore((s) => s.entries.some((e) => e.timestamp > s.lastSeenAt));
  // The notifications page is a child page; a parent (on Sosial) has no bell.
  const isParent = useIsParentSession();
  if (isParent) return null;
  return (
    <button
      type="button"
      onClick={() => navigate('/bildirişlər')}
      aria-label={hasUnread ? 'Bildirişlər (oxunmamış var)' : 'Bildirişlər'}
      className="press focus-ring relative flex size-11 items-center justify-center rounded-full border border-border bg-bg text-base hover:bg-border-soft"
    >
      <Bell size={17} />
      {hasUnread && <span className="absolute right-2.5 top-2.5 size-2.5 rounded-full border-2 border-surface bg-error" aria-hidden />}
    </button>
  );
}

export function XpPill({ children }: { children: ReactNode }) {
  return (
    <div data-tour="xp" className="flex items-center whitespace-nowrap rounded-full bg-sand-tint px-4 py-2.5 text-body-sm font-bold text-sand-text">
      {children}
    </div>
  );
}
