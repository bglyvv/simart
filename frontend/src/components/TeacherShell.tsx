import { useMemo, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { GraduationCap, LogOut } from 'lucide-react';
import LogoMark from './LogoMark';
import BetaBanner from './BetaBanner';
import { useUiStore } from '../store/useUiStore';
import { useTeacherStore } from '../store/useTeacherStore';
import { Icon } from '../lib/icons';
import { unreadTotal, useChatInbox, type Viewer } from '../lib/chatService';
import { UnreadBadge } from './Sidebar';

const NAV_ITEMS = [
  { key: 'exams', icon: 'exam', label: 'İmtahanlar', path: '/muellim' },
  { key: 'quizzes', icon: 'quiz', label: 'Viktorinalar', path: '/muellim/viktorinalar' },
  { key: 'classes', icon: 'classes', label: 'Siniflər', path: '/muellim/sinifler' },
  { key: 'messages', icon: 'chat', label: 'Mesajlar', path: '/muellim/mesajlar' },
  { key: 'lessons', icon: 'lesson', label: 'Dərslər', path: '/muellim/dersler' },
  { key: 'grading', icon: 'grading', label: 'Qiymətləndirmə', path: '/muellim/qiymetlendirme' },
  { key: 'password', icon: 'gear', label: 'Şifrə', path: '/muellim/sifre' },
];

const navItemBase =
  'flex items-center gap-3 rounded-sm px-3 py-2.5 text-body font-medium text-text-700 transition-colors';
const navItemActive = 'bg-nav-active text-text-900 font-semibold';

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const teacher = useTeacherStore((s) => s.teacher);
  const logout = useTeacherStore((s) => s.logoutTeacher);
  const navigate = useNavigate();
  const viewer = useMemo<Viewer | null>(
    () => (teacher ? { kind: 'teacher', token: teacher.token, id: teacher.teacherId } : null),
    [teacher],
  );
  const unread = unreadTotal(useChatInbox(viewer).conversations);

  return (
    <div className="flex h-full flex-col border-r border-border bg-surface px-5 py-6">
      <div className="flex items-center px-3">
        <LogoMark height={28} />
      </div>
      <div className="mt-4 mb-6 flex items-center gap-2 px-3 text-caption font-bold tracking-[1.2px] text-text-400">
        <GraduationCap size={14} />
        MÜƏLLİM PANELİ
      </div>
      <div className="scrollbar-thin flex-1 overflow-y-auto">
        <nav className="flex flex-col gap-1">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.key}
              to={item.path}
              end
              onClick={onNavigate}
              className={({ isActive }) => `${navItemBase} ${isActive ? navItemActive : 'hover:bg-surface-alt'}`}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-alt text-text-700">
                <Icon name={item.icon} size={16} />
              </span>
              <span className="flex-1">{item.label}</span>
              {item.key === 'messages' && unread > 0 && <UnreadBadge count={unread} />}
            </NavLink>
          ))}
        </nav>
      </div>
      <div className="mt-4 rounded-md border border-border bg-surface-alt p-4">
        <div className="flex items-center gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-white">
            <GraduationCap size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-text-900">{teacher?.name ?? 'Müəllim'}</p>
            <p className="truncate text-xs text-text-500">{teacher?.email ?? '—'}</p>
          </div>
        </div>
        <button
          onClick={() => {
            logout();
            navigate('/muellim/giris');
          }}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-sm border border-border bg-surface py-2 text-body-sm font-semibold text-text-700 hover:bg-surface-alt"
        >
          <LogOut size={15} /> Çıxış
        </button>
      </div>
    </div>
  );
}

/** Teacher pages' layout: persistent sidebar on tablet/desktop, a drawer on
 *  phones. A fork of AdminShell/AdminSidebar (different persona, own nav). */
export default function TeacherShell({ children }: { children: ReactNode }) {
  const mobileOpen = useUiStore((s) => s.mobileMenuOpen);
  const closeMobileMenu = useUiStore((s) => s.closeMobileMenu);

  return (
    <div className="flex min-h-screen w-full flex-col bg-bg md:h-screen md:overflow-hidden">
      <BetaBanner />
      <div className="flex w-full flex-1 md:min-h-0">
        <aside className="hidden w-[var(--sidebar-w)] shrink-0 md:block">
          <SidebarContent />
        </aside>
        <AnimatePresence>
          {mobileOpen && (
            <motion.div className="fixed inset-0 z-40 md:hidden" initial="closed" animate="open" exit="closed">
              <motion.div
                className="absolute inset-0 bg-text-900/40"
                variants={{ open: { opacity: 1 }, closed: { opacity: 0 } }}
                onClick={closeMobileMenu}
              />
              <motion.div
                className="absolute inset-y-0 left-0 w-[85%] max-w-72"
                variants={{ open: { x: 0 }, closed: { x: '-100%' } }}
                transition={{ type: 'spring', stiffness: 360, damping: 36 }}
              >
                <SidebarContent onNavigate={closeMobileMenu} />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex min-w-0 flex-1 flex-col bg-bg md:overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
