import { NavLink } from 'react-router-dom';
import { Menu } from 'lucide-react';
import { Icon } from '../lib/icons';
import { useUiStore } from '../store/useUiStore';
import { useIsParentSession } from '../store/useAppStore';

// The 4 fixed slots, confirmed with the user (Phase 8): the core daily loop —
// check in, do habits, watch content, play a game. Everything else (Ailə
// Üzvləri, Sosial, Liqalar, Məqsədlər, Cüzdan, Bildirişlər, plus the
// parent-only Analitika/Tənzimləmələr) lives behind the 5th "Daha" slot,
// which reuses the existing full-nav drawer (Sidebar's mobile slide-over)
// rather than a second, separate overflow sheet.
const PRIMARY_ITEMS = [
  { key: 'home', icon: 'home', label: 'Ana Səhifə', path: '/ana-sehife' },
  { key: 'habits', icon: 'check-square', label: 'Vərdişlər', path: '/vərdişlər' },
  { key: 'animation', icon: 'play', label: 'Animasiya', path: '/animasiya' },
  { key: 'games', icon: 'puzzle', label: 'Oyunlar', path: '/oyunlar' },
];

// A parent session is the parent view (the child pages are for child
// accounts only), so its bar holds the parent pages instead.
const PARENT_ITEMS = [
  { key: 'analytics', icon: 'chart-bar', label: 'Analitika', path: '/analitika' },
  { key: 'family', icon: 'family', label: 'Ailə', path: '/ailə-üzvləri' },
  { key: 'child-messages', icon: 'chat', label: 'Mesajlar', path: '/usaq-mesajlari' },
  { key: 'social', icon: 'users', label: 'Sosial', path: '/sosial' },
];

// An inset (negative) offset instead of Button/Sidebar's usual outward one —
// this bar sits flush against the screen edge, so an outward ring would get
// clipped by the viewport rather than fully visible.
// The press scale goes on the icon only (`group-active:` below), so the
// label never blurs mid-scale. Inactive labels are text-500 for contrast.
const itemClass = (isActive: boolean) =>
  `group focus-ring-inset flex min-h-14 flex-1 flex-col items-center justify-center gap-1 py-2 text-[12px] font-medium ${
    isActive ? 'text-primary font-semibold' : 'text-text-500'
  }`;
const iconClass =
  'flex transition-transform duration-[160ms] ease-out group-active:scale-90 motion-reduce:group-active:scale-100';

/** Mobile-only fixed bottom tab bar — the phone-native counterpart to the
 * desktop/tablet Sidebar. Lives in AppShell, so every family/parent screen
 * gets it automatically. */
export default function BottomNav() {
  const openMobileMenu = useUiStore((s) => s.openMobileMenu);
  const items = useIsParentSession() ? PARENT_ITEMS : PRIMARY_ITEMS;

  return (
    <nav
      aria-label="Əsas menyu"
      className="fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-border bg-surface/95 backdrop-blur-sm md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {items.map((item) => (
        <NavLink key={item.key} to={item.path} className={({ isActive }) => itemClass(isActive)}>
          {({ isActive }) => (
            <>
              <span className={iconClass}>
                <Icon name={item.icon} size={21} className={isActive ? 'text-primary' : 'text-text-500'} />
              </span>
              <span>{item.label}</span>
            </>
          )}
        </NavLink>
      ))}
      <button type="button" data-tour="bottomnav-more" onClick={openMobileMenu} aria-label="Daha çox" aria-haspopup="dialog" className={itemClass(false)}>
        <span className={iconClass}>
          <Menu size={21} />
        </span>
        <span>Daha</span>
      </button>
    </nav>
  );
}
