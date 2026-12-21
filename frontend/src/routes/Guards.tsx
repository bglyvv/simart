import { useEffect, useState, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAppStore, useActiveChild, useFamilySession } from '../store/useAppStore';
import { useAdminStore } from '../store/useAdminStore';
import { usePartnerStore } from '../store/usePartnerStore';
import { useTeacherStore } from '../store/useTeacherStore';
import { fetchActiveFocusLock } from '../lib/focusService';
import LandingPage from '../pages/LandingPage';
import { appEntryPath } from '../lib/appEntry';

/** Routes that need a created family profile (the "kid app" + analytics/settings).
 *  Checks `parent` first, not just whether any child exists (a real gap before
 *  this: a parent with no child yet got bounced to signup instead of
 *  add-child) — same two-step logic as RootRedirect below, now applied
 *  consistently at every entry point. */
export function RequireFamily({ children }: { children: ReactNode }) {
  const session = useFamilySession();
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  const childCount = useAppStore((s) => s.children.length);
  // A child account is its own (only) child: straight into the child pages.
  if (isChildAccount) return <>{children}</>;
  if (!session) return <Navigate to="/giris" replace />;
  if (childCount === 0) return <Navigate to="/usaq-elave-et" replace />;
  return <>{children}</>;
}

/** Pages only a parent account uses (Ailə Üzvləri, a child's profile card),
 *  even without the PIN. A child account is sent to its home page. */
export function RequireParentAccount({ children }: { children: ReactNode }) {
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  if (isChildAccount) return <Navigate to="/ana-sehife" replace />;
  return <RequireFamily>{children}</RequireFamily>;
}

/** Routes gated behind the parent PIN (analytics, the parent's messages
 *  view). A child account never opens them, whatever it does. */
export function RequireParentAuth({ children }: { children: ReactNode }) {
  const session = useFamilySession();
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  const childCount = useAppStore((s) => s.children.length);
  const authed = useAppStore((s) => s.authedAsParent);
  if (isChildAccount) return <Navigate to="/ana-sehife" replace />;
  if (!session) return <Navigate to="/giris" replace />;
  if (childCount === 0) return <Navigate to="/usaq-elave-et" replace />;
  if (!authed) return <Navigate to="/aile-qapisi" replace />;
  return <>{children}</>;
}

/** Gates `/animasiya` behind an active focus lock (the "2 video limit reached"
 *  cooldown) — a real, pre-existing gap before this: nothing ever actually
 *  stopped a child from navigating straight back to the player mid-lock, the
 *  countdown on FocusModePage was purely cosmetic. For a backend-synced child,
 *  checks the real lock (GET .../lock/active) so it can't be bypassed by just
 *  clearing localStorage; for a local-only child (no backend account), checks
 *  the active child's own local `focusLockUntil` the same way FocusModePage
 *  already did. */
export function RequireNotFocusLocked({ children }: { children: ReactNode }) {
  const session = useFamilySession();
  const child = useActiveChild();
  const syncFocusLockUntil = useAppStore((s) => s.syncFocusLockUntil);
  const useBackend = !!(session?.familyId && child?.childId);
  const [checked, setChecked] = useState(!useBackend);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!useBackend || !session || !child?.childId) return;
    let cancelled = false;
    fetchActiveFocusLock(child.childId, session.token)
      .then((lock) => {
        if (cancelled) return;
        syncFocusLockUntil(lock ? new Date(lock.lockedUntil).getTime() : null);
        setChecked(true);
      })
      .catch((err) => {
        // Backend unreachable — fail open rather than stranding the child
        // behind a check that can never resolve; any local focusLockUntil
        // still applies below regardless.
        console.error('Fokus kilidi yoxlanıla bilmədi:', err);
        if (!cancelled) setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [useBackend, session?.familyId, child?.childId]);

  if (!checked) return null;

  const isLocked = !!child && child.focusLockUntil !== null && child.focusLockUntil > Date.now();
  if (isLocked) return <Navigate to="/focus-mode" replace />;
  return <>{children}</>;
}

/** Gates the admin panel — a separate persona/store from the family side (see
 *  useAdminStore's doc comment: local-only demo auth, no backend admin login yet). */
export function RequireAdminAuth({ children }: { children: ReactNode }) {
  const authedAsAdmin = useAdminStore((s) => s.authedAsAdmin);
  if (!authedAsAdmin) return <Navigate to="/admin/login" replace />;
  return <>{children}</>;
}

/** Gates the partner panel — a separate persona/store from both the family
 *  and admin sides (see usePartnerStore). */
export function RequirePartnerAuth({ children }: { children: ReactNode }) {
  const authedAsPartner = usePartnerStore((s) => s.authedAsPartner);
  if (!authedAsPartner) return <Navigate to="/partners/login" replace />;
  return <>{children}</>;
}

/** An exam-panel exam is for child accounts only: a logged-out visitor goes
 *  to the panel's login, a parent session to the panel (which explains
 *  that it's for children). */
export function PanelExamRoute({ children }: { children: ReactNode }) {
  const session = useFamilySession();
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  if (isChildAccount) return <>{children}</>;
  if (!session) return <Navigate to="/giris?next=/imtahan-paneli" replace />;
  return <Navigate to="/imtahan-paneli" replace />;
}

export function RequireTeacherAuth({ children }: { children: ReactNode }) {
  const authedAsTeacher = useTeacherStore((s) => s.authedAsTeacher);
  if (!authedAsTeacher) return <Navigate to="/muellim/giris" replace />;
  return <>{children}</>;
}

/** Unknown paths ("*"): a logged-in family goes into the app, anyone else gets
 *  the public landing page. "/" itself always renders LandingPage (see App.tsx)
 *  — a logged-in family can still visit it, and its "Daxil ol" button takes
 *  them straight into the app instead of to the login form. */
export function RootRedirect() {
  const session = useFamilySession();
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  const childCount = useAppStore((s) => s.children.length);
  const entry = appEntryPath(!!session, childCount, isChildAccount);
  if (!entry) return <LandingPage />;
  return <Navigate to={entry} replace />;
}
