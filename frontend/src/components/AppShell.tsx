import { useEffect, type ReactNode } from 'react';
import Sidebar from './Sidebar';
import BottomNav from './BottomNav';
import ThemeFab from './ThemeFab';
import { useUiStore } from '../store/useUiStore';
import { useAppStore, useActiveChild, useFamilySession } from '../store/useAppStore';
import { fetchChildXp } from '../lib/habitsService';
import { useActiveThemeId } from '../lib/useActiveTheme';
import LiveLessonBanner from './lesson/LiveLessonBanner';
import BetaBanner from './BetaBanner';
import { GuideSlotContext } from './guide/tourData';

/** Applies the active child's own chosen color theme (see src/lib/themes.ts
 * and index.css's [data-theme] blocks) to the whole document — every page
 * routes through AppShell, so this is the one place that needs to know
 * about theming at all. Forced back to DEFAULT_THEME while authedAsParent
 * is true, regardless of what the child has chosen — a parent always sees
 * the app's normal look (see ThemeFab's own doc comment for why this is a
 * child-only preference). */
function useApplyChildTheme() {
  const theme = useActiveThemeId();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
}

/** Pages call this to wire Topbar's hamburger button to the mobile drawer.
 *  Backed by a plain external store (not React context) so it works no matter
 *  where in the tree it's called from, including in the page component that
 *  renders <AppShell> itself. */
export function useOpenMobileMenu() {
  return useUiStore((s) => s.openMobileMenu);
}

/** Runs once per active backend-synced child (every login, every child
 * switch) and overwrites the local xp display with the real ledger total —
 * see useAppStore's syncXp doc comment for why this exists. Lives in
 * AppShell rather than on any one page so every family screen's XP display
 * (and, more importantly, every spend attempt's "can I afford it" check)
 * reads the real number, not whichever page happened to fetch it last. */
function useSyncXp() {
  const token = useFamilySession()?.token;
  const child = useActiveChild();
  const syncXp = useAppStore((s) => s.syncXp);
  const childId = child?.childId;

  useEffect(() => {
    if (!childId || !token) return;
    let cancelled = false;
    fetchChildXp(childId, token)
      .then((totalXp) => {
        if (!cancelled) syncXp(totalXp);
      })
      .catch((err) => console.error('XP sinxronlaşdırıla bilmədi:', err));
    return () => {
      cancelled = true;
    };
  }, [childId, token, syncXp]);
}

/** Shared, fully responsive shell for the dashboard-style screens: a persistent
 *  sidebar on tablet/desktop, a slide-over drawer on mobile, and a scrollable
 *  main column that fills whatever space remains. */
export default function AppShell({ children }: { children: ReactNode }) {
  const mobileOpen = useUiStore((s) => s.mobileMenuOpen);
  const closeMobileMenu = useUiStore((s) => s.closeMobileMenu);
  useSyncXp();
  useApplyChildTheme();
  // ThemeFab floats over the bottom-right corner: leave room under the page
  // so its last controls (e.g. InviteCard's «Skan et») can scroll clear of it.
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const activeChild = useActiveChild();
  const fabShown = !authedAsParent && !!activeChild && !activeChild.themeButtonHidden;

  return (
    <GuideSlotContext.Provider value={true}>
      <div className="flex min-h-dvh w-full flex-col bg-bg md:h-dvh md:overflow-hidden">
        <BetaBanner />
        <div className="flex w-full flex-1 md:min-h-0">
          <Sidebar mobileOpen={mobileOpen} onMobileClose={closeMobileMenu} />
          <div
            className={`flex min-w-0 flex-1 flex-col bg-bg md:overflow-y-auto ${
              fabShown
                ? 'pb-[calc(9rem+env(safe-area-inset-bottom)+var(--live-banner-space,0px))] md:pb-[calc(5.5rem+var(--live-banner-space-md,0px))]'
                : 'pb-[calc(4rem+env(safe-area-inset-bottom)+var(--live-banner-space,0px))] md:pb-[var(--live-banner-space-md,0px)]'
            }`}
          >
            <LiveLessonBanner />
            {children}
          </div>
        </div>
        <BottomNav />
        <ThemeFab />
      </div>
    </GuideSlotContext.Provider>
  );
}
