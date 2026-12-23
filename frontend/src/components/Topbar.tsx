import type { ReactNode } from 'react';
import { Bell } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useActivityStore } from '../store/useActivityStore';
import { useActiveChild, useAppStore, useIsParentSession } from '../store/useAppStore';
import { initialsOf } from './ui/initials';
import GuideButton from './guide/GuideButton';
import PageTopbar, { InitialsBadge, type PageTopbarProps } from './PageTopbar';

export default function Topbar({ actions, ...rest }: PageTopbarProps) {
  return (
    <PageTopbar
      {...rest}
      actions={
        <>
          <GuideButton />
          {actions}
        </>
      }
    />
  );
}

/** The round initials badge in the Topbar: the parent in a parent session,
 *  else the active child. Never sample initials. */
export function AvatarButton({ initials }: { initials?: string }) {
  const isParent = useIsParentSession();
  const parentName = useAppStore((s) => s.parent?.name);
  const childName = useActiveChild()?.name;
  return <InitialsBadge initials={initials ?? initialsOf(isParent ? parentName : (childName ?? parentName))} />;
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
