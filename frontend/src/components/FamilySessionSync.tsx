import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAppStore, getFamilySession } from '../store/useAppStore';
import { fetchMe, IdentityApiError } from '../lib/identityService';

/** Keeps the logged-in account's link state fresh: reads `GET /api/identity/me`
 *  when the app loads and whenever the tab comes back into focus (at most once
 *  every 10 s), so a link or unlink made on the other side shows up here — a
 *  child's Social opens, a parent's new child appears, a parent who moved
 *  into the child's family gets its fresh token. Renders nothing.
 *  A 401 means the account was deactivated (or the token expired): the
 *  session ends and the person is sent to the login page. */
export default function FamilySessionSync() {
  // Keyed on who is logged in, not on the token: a parent's /me returns a
  // fresh token every time, which must not restart this.
  const accountKey = useAppStore((s) =>
    s.childAccount ? `child:${s.childAccount.childId}` : s.parent?.token ? `parent:${s.parent.parentId}` : '',
  );
  const applyMe = useAppStore((s) => s.applyMe);
  const resetAll = useAppStore((s) => s.resetAll);
  const navigate = useNavigate();
  // useNavigate's function can change on every navigation; a ref keeps this
  // effect from re-running (and refetching) on each page change.
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);
  const lastRun = useRef(0);

  useEffect(() => {
    if (!accountKey) return;
    let cancelled = false;

    function refresh(force: boolean) {
      if (!force && Date.now() - lastRun.current < 10_000) return;
      const token = getFamilySession()?.token;
      if (!token) return;
      lastRun.current = Date.now();
      fetchMe(token)
        .then((me) => {
          if (!cancelled) applyMe(me);
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof IdentityApiError && err.status === 401) {
            resetAll();
            toast.error('Sessiyanın vaxtı bitib. Yenidən daxil olun.');
            navigateRef.current('/giris', { replace: true });
          }
          // Offline or a server error: keep what we have and try next time.
        });
    }

    const onFocus = () => refresh(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh(false);
    };
    refresh(true);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accountKey, applyMe, resetAll]);

  return null;
}
