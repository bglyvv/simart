import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { Lock } from 'lucide-react';
import LogoMark from './LogoMark';
import ChildSwitcher from './ChildSwitcher';
import MobileDrawer from './MobileDrawer';
import navData from '../data/sidebarNav.json';
import { useAppStore, useActiveChild, useFamilySession } from '../store/useAppStore';
import { Icon } from '../lib/icons';
import { isPathEnabled } from '../lib/features';
import ThemeAvatar from './illustrations/ThemeAvatar';
import { unreadTotal, useChatInbox, type Viewer } from '../lib/chatService';

// "SaaS + gamification" redesign: the active nav item is a solid primary
// pill with a white icon/label, matching every desktop mockup in the PDF —
// reversing the prior "premium minimal" pass's neutral-highlight treatment.
const navItemBase =
  'th-nav-item flex items-center gap-3 rounded-sm px-3 py-2.5 text-body font-medium text-text-700 transition-colors focus-ring';
const navItemActive = 'bg-nav-active text-white font-semibold';

function NavIcon({ icon, isActive = false }: { icon: string; isActive?: boolean }) {
  return (
    <span
      className={`th-nav-icon flex size-8 shrink-0 items-center justify-center rounded-sm ${isActive ? 'bg-transparent text-white' : 'bg-surface-alt text-text-700'}`}
    >
      <Icon name={icon} size={17} />
    </span>
  );
}

/** The child's unread messages, kept live (the messages page shares the
 *  same long-poll). Idle for a parent session or a local-only child. */
function useChildUnread(enabled: boolean): number {
  const token = useFamilySession()?.token;
  const childId = useActiveChild()?.childId;
  const viewer = useMemo<Viewer | null>(
    () => (enabled && token && childId ? { kind: 'child', token, id: childId } : null),
    [enabled, token, childId],
  );
  return unreadTotal(useChatInbox(viewer).conversations);
}

export function UnreadBadge({ count }: { count: number }) {
  return (
    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-error px-1.5 text-[12px] font-bold text-white">
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** `parentOnly` items (Analitika Paneli, Ailə Üzvləri) only make sense for a
 * parent reviewing the family — a plain child session doesn't see them at
 * all, not greyed out, same as every other parent-only control in this app.
 * `childOnly` (Oyunlar) is the other direction — it's a kid's own feature,
 * not something a parent reviewing data needs cluttering their nav. */
function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const unread = useChildUnread(!authedAsParent);
  // An unlinked child account can't use Social until a parent is linked: the
  // item stays (it opens the "add a parent" screen) but shows a lock.
  const socialLocked = useAppStore((s) => !!s.childAccount && !s.childAccount.linked);
  const items = navData.nav.filter((item) => {
    if (!isPathEnabled(item.path)) return false;
    if (item.parentOnly) return authedAsParent;
    if (item.childOnly) return !authedAsParent;
    return true;
  });

  return (
    <nav data-tour="nav-menu" className="flex flex-col gap-1">
      {items.map((item) => (
        <NavLink
          key={item.key}
          to={item.path}
          onClick={onNavigate}
          className={({ isActive }) => `${navItemBase} ${isActive ? navItemActive : 'hover:bg-surface-alt'}`}
        >
          {({ isActive }) => (
            <>
              <NavIcon icon={item.icon} isActive={isActive} />
              <span className="flex-1">{item.label}</span>
              {item.key === 'messages' && unread > 0 && <UnreadBadge count={unread} />}
              {item.key === 'social' && socialLocked && (
                <Lock size={15} aria-label="Kilidli: valideyn əlavə et" className={isActive ? 'text-white' : 'text-text-400'} />
              )}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const child = useActiveChild();
  const multiChild = useAppStore((s) => s.children.length > 1);
  // Switching which child the app is acting as is a parent action — a plain
  // child session (hasn't unlocked the Master PIN this session) never sees
  // the option at all, not even disabled; they just see their own profile,
  // same read-only card a single-child family always showed.
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const xp = child?.xp ?? 0;

  return (
    <div className="th-sidebar flex h-full flex-col border-r border-border bg-surface px-5 py-6">
      <div className="flex items-center px-3">
        <LogoMark height={28} />
      </div>

      <div className="h-8" />

      <div className="scrollbar-thin -m-1 flex-1 overflow-y-auto p-1">
        <NavLinks onNavigate={onNavigate} />
      </div>

      {multiChild && authedAsParent ? (
        <div className="mt-4" data-tour="child-switcher">
          <ChildSwitcher />
        </div>
      ) : (
        <div className="th-profile-card mt-4 flex items-center gap-3 rounded-md border border-border bg-surface-alt p-4">
          <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-xl">
            <ThemeAvatar emoji={child?.avatar ?? '🐰'} name={child?.name} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-text-900">{child?.name ?? 'Uşaq'}</p>
            <p className="truncate text-xs text-text-500">{xp.toLocaleString('az-AZ')} XP · Aktiv Profil</p>
          </div>
        </div>
      )}
    </div>
  );
}

/** Desktop: a static full-height column. Mobile: a slide-over drawer opened from the Topbar. */
export default function Sidebar({ mobileOpen, onMobileClose }: { mobileOpen: boolean; onMobileClose: () => void }) {
  return (
    <>
      <aside className="hidden w-[var(--sidebar-w)] shrink-0 md:block">
        <SidebarContent />
      </aside>

      <MobileDrawer open={mobileOpen} onClose={onMobileClose}>
        <SidebarContent onNavigate={onMobileClose} />
      </MobileDrawer>
    </>
  );
}
