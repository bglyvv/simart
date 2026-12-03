import { useEffect, useState } from 'react';

/** Seconds left, ticking locally from the server's `remainingMs` (measured on
 *  the server, so device clocks don't matter) and when that value arrived. */
export function useCountdown(remainingMs: number, receivedAt: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [active]);
  if (!active) return 0;
  return Math.max(0, Math.ceil((remainingMs - (now - receivedAt)) / 1000));
}
