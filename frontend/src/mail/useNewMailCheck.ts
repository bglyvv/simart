import { useEffect } from 'react';
import { sync } from './mailboxStore';

/** Between the end of one check and the start of the next. */
const CHECK_MS = 10_000;
/** The list's first page is read this often even if no count changed. */
const LIST_MS = 60_000;
/** Failing checks space out up to this. */
const MAX_WAIT_MS = 60_000;
/** Coming back checks at once, but no more often than this. */
const RETURN_GAP_MS = 3_000;
/** After a check whose answer a change made useless. */
const REPEAT_MS = 2_000;

/** Looks for new mail while the page is visible: the counts every 10 s, the
 *  list when they change and every minute, and everything at once on coming
 *  back to the page or online. Nothing runs while the page is hidden. */
export function useNewMailCheck() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let run = 0;
    let busy = false;
    let failures = 0;
    let repeated = false;
    let away = false;
    let lastList = Date.now();
    let lastReturn = 0;

    const visible = () => document.visibilityState === 'visible';

    function plan(ms: number, withList = false) {
      clearTimeout(timer);
      timer = !stopped && visible() ? setTimeout(() => void check(withList), ms) : undefined;
    }

    async function check(withList: boolean) {
      clearTimeout(timer);
      timer = undefined;
      const mine = ++run;
      const full = withList || Date.now() - lastList >= LIST_MS;
      busy = true;
      const outcome = await sync({ quick: !full });
      if (stopped || mine !== run) return;
      busy = false;
      if (outcome === 'failed') {
        failures += 1;
        plan(Math.min(MAX_WAIT_MS, CHECK_MS * 2 ** failures));
        return;
      }
      failures = 0;
      if (full) lastList = Date.now();
      repeated = outcome === 'dropped' && !repeated;
      plan(repeated ? REPEAT_MS : CHECK_MS);
    }

    function comeBack() {
      if (!visible()) return;
      const wait = lastReturn + RETURN_GAP_MS - Date.now();
      if (wait <= 0) {
        lastReturn = Date.now();
        void check(true);
      } else if (!busy && (timer === undefined || failures > 0)) {
        plan(wait, true);
      }
    }

    const onVisibility = () => {
      if (visible()) return comeBack();
      clearTimeout(timer);
      timer = undefined;
    };
    // Clicking into the open message's frame blurs the window too; the
    // document still has the focus then, and that isn't leaving.
    const onBlur = () => setTimeout(() => (away = !document.hasFocus()));
    const onFocus = () => {
      if (away) comeBack();
      away = false;
    };

    plan(CHECK_MS);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', comeBack);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', comeBack);
    };
  }, []);
}
