import { useLayoutEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import LogoMark from './LogoMark';
import MobileDrawer from './MobileDrawer';
import { useAdminStore } from '../store/useAdminStore';
import { Icon } from '../lib/icons';

const NAV_ITEMS = [
  { key: 'content', icon: 'play', label: 'Məzmun', path: '/admin' },
  { key: 'habits', icon: 'check-square', label: 'Vərdişlər', path: '/admin/habits' },
  { key: 'accounts', icon: 'users', label: 'Hesablar', path: '/admin/accounts' },
  { key: 'proposals', icon: 'gift', label: 'Mükafat Təklifləri', path: '/admin/proposals' },
  { key: 'books', icon: 'books', label: 'Kitablar', path: '/admin/books' },
  { key: 'messages', icon: 'mail', label: 'Mesajlar', path: '/admin/messages' },
  { key: 'exams', icon: 'exam', label: 'İmtahanlar', path: '/admin/exams' },
  { key: 'grading', icon: 'grading', label: 'Qiymətləndirmə', path: '/admin/grading' },
  { key: 'teachers', icon: 'teacher', label: 'Müəllimlər', path: '/admin/teachers' },
  { key: 'partners', icon: 'handshake', label: 'Partnyorlar', path: '/admin/partners' },
  { key: 'admins', icon: 'shield', label: 'Adminlər', path: '/admin/admins' },
  { key: 'resources', icon: 'server', label: 'Resurslar', path: '/admin/resources' },
];

// Same active treatment as the family Sidebar: white text and a clear icon
// tile on the solid primary pill (navy on purple was about 2:1).
const navItemBase =
  'focus-ring flex items-center gap-3 rounded-sm px-3 py-2 text-body font-medium text-text-700 transition-colors';
const navItemActive = 'bg-nav-active text-white font-semibold';

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const admin = useAdminStore((s) => s.admin);
  const { pathname } = useLocation();
  const listRef = useRef<HTMLDivElement>(null);

  // On a short screen, bring the active item into the menu's visible part.
  // Not scrollIntoView: that could scroll the page as well.
  useLayoutEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector('[aria-current="page"]');
    if (!list || !item) return;
    const [outer, inner] = [list.getBoundingClientRect(), item.getBoundingClientRect()];
    if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom + 8;
    else if (inner.top < outer.top) list.scrollTop -= outer.top - inner.top + 8;
  }, [pathname]);

  return (
    <div className="flex h-full flex-col border-r border-border bg-surface px-5 py-6">
      <div className="flex items-center px-3">
        <LogoMark height={28} />
      </div>

      <div className="mt-4 mb-6 flex items-center gap-2 px-3 text-caption font-bold tracking-[1.2px] text-text-500">
        <ShieldCheck size={14} />
        İDARƏETMƏ
      </div>

      <div ref={listRef} className="scrollbar-thin -m-1 flex-1 overflow-y-auto p-1">
        <nav className="flex flex-col gap-1">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.key}
              to={item.path}
              end
              onClick={onNavigate}
              className={({ isActive }) => `${navItemBase} ${isActive ? navItemActive : 'hover:bg-surface-alt'}`}
            >
              {({ isActive }) => (
                <>
                  <span
                    className={`flex size-8 shrink-0 items-center justify-center rounded-sm ${isActive ? 'bg-transparent text-white' : 'bg-surface-alt text-text-700'}`}
                  >
                    <Icon name={item.icon} size={16} />
                  </span>
                  <span>{item.label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="mt-4 flex items-center gap-3 rounded-md border border-border bg-surface-alt p-4">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-white">
          <ShieldCheck size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-text-900">{admin?.name ?? 'Admin'}</p>
          <p className="truncate text-xs text-text-500">{admin?.email ?? '—'}</p>
        </div>
      </div>
    </div>
  );
}

/** Desktop: a static full-height column. Mobile: a slide-over drawer opened from the Topbar.
 *  Mirrors the family-facing Sidebar.tsx structure, but for the separate admin persona —
 *  own nav items, own identity footer, no shared state with useAppStore/Sidebar. */
export default function AdminSidebar({ mobileOpen, onMobileClose }: { mobileOpen: boolean; onMobileClose: () => void }) {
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
