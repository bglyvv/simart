import { useEffect, useRef } from 'react';
import { CalendarClock, Timer } from 'lucide-react';
import { useCountdown } from '../../lib/useCountdown';
import { formatDateTime } from '../../lib/examService';

const DAY_SECONDS = 24 * 60 * 60;
const MAX_TIMEOUT_MS = 2 ** 31 - 1; // setTimeout fires at once beyond this (~24.8 days)

const pad = (n: number) => String(n).padStart(2, '0');

/** "05:12:33" */
function formatHms(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  return `${pad(h)}:${pad(m)}:${pad(totalSeconds % 60)}`;
}

/** An upcoming exam's start: the date while more than 24 hours are left, a
 *  live countdown in the last 24 hours. Counts from the server's
 *  `startsInMs` (and when it arrived), so the device clock doesn't matter.
 *  `onOpen` fires once the start time is reached, so the caller can reload
 *  and let the child in without a manual refresh. */
export default function StartCountdown({
  startsAt,
  startsInMs,
  receivedAt,
  onOpen,
  big = false,
}: {
  startsAt: string;
  startsInMs: number;
  receivedAt: number;
  onOpen: () => void;
  big?: boolean;
}) {
  const secondsLeft = useCountdown(startsInMs, receivedAt, true);
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);

  useEffect(() => {
    const left = startsInMs - (Date.now() - receivedAt);
    if (left > MAX_TIMEOUT_MS) return;
    // a moment after zero, so the server agrees it has started
    const t = setTimeout(() => onOpenRef.current(), Math.max(0, left) + 500);
    return () => clearTimeout(t);
  }, [startsInMs, receivedAt]);

  const live = secondsLeft <= DAY_SECONDS;

  if (big) {
    return live ? (
      <div className="flex flex-col items-center gap-1 rounded-md bg-surface-alt p-5 text-center">
        <span className="text-body-sm font-semibold text-primary">İmtahanın başlamasına qalıb</span>
        <span className="font-display text-h2 font-bold tabular-nums text-text-900" aria-live="off">
          {formatHms(secondsLeft)}
        </span>
        <span className="text-caption text-text-500">Vaxt çatanda imtahan avtomatik açılacaq</span>
      </div>
    ) : (
      <div className="flex items-center gap-3 rounded-md bg-surface-alt p-4 text-body-sm text-text-700">
        <CalendarClock size={20} className="shrink-0 text-primary" />
        <span>
          İmtahan <b className="text-text-900">{formatDateTime(startsAt)}</b> tarixində başlayacaq.
        </span>
      </div>
    );
  }

  return live ? (
    <span className="flex items-center gap-1 font-semibold tabular-nums text-primary">
      <Timer size={12} /> Başlamağa {formatHms(secondsLeft)}
    </span>
  ) : (
    <span className="flex items-center gap-1">
      <CalendarClock size={12} /> Başlayır: {formatDateTime(startsAt)}
    </span>
  );
}
