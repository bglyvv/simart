import type { ReactNode } from 'react';
import { AlertTriangle, CircleCheck, CircleHelp, OctagonAlert } from 'lucide-react';
import Badge from '../ui/Badge';
import Card from '../ui/Card';
import Skeleton from '../ui/Skeleton';
import { UNKNOWN, usageLevel, usagePercent, type Health, type UsageLevel } from './format';

export function Section({
  id,
  title,
  text,
  badge,
  busy,
  children,
}: {
  id: string;
  title: string;
  text: string;
  badge?: ReactNode;
  busy: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} aria-busy={busy || undefined}>
      {/* relative: keeps the hidden screen-reader texts inside the scrolling column. */}
      <Card padding="md" className="relative flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h2 id={id} className="font-display text-h3 font-semibold text-text-900">
              {title}
            </h2>
            <p className="text-body-sm text-text-500">{text}</p>
          </div>
          {badge}
        </div>
        {children}
      </Card>
    </section>
  );
}

const HEALTH = {
  ok: { tone: 'green', label: 'İşləyir', Icon: CircleCheck },
  warning: { tone: 'amber', label: 'Diqqət', Icon: AlertTriangle },
  critical: { tone: 'red', label: 'Kritik', Icon: OctagonAlert },
  stale: { tone: 'amber', label: 'Cavab yoxdur', Icon: CircleHelp },
} as const;

/** The section in one word. */
export function HealthBadge({ health }: { health: Health }) {
  const { tone, label, Icon } = HEALTH[health];
  return (
    <Badge tone={tone}>
      <Icon size={14} aria-hidden /> {label}
    </Badge>
  );
}

const LEVEL_FILL: Record<UsageLevel, string> = {
  unknown: '',
  ok: 'bg-primary',
  warning: 'bg-sand',
  critical: 'bg-error',
};

/** "Used of limit" with a bar. Without a limit there is no bar to fill, and
 *  the text says so. */
export function UsageMeter({
  label,
  used,
  limit,
  format,
}: {
  label: string;
  used: number | null;
  limit: number | null;
  format: (n: number | null) => string;
}) {
  const level = usageLevel(used, limit);
  const percent = used != null && limit ? usagePercent(used, limit) : null;
  const note =
    level === 'critical'
      ? 'Kritik: demək olar ki, doludur'
      : level === 'warning'
        ? 'Diqqət: dolmağa yaxındır'
        : used == null
          ? 'Ölçülə bilmədi'
          : percent
            ? 'Normal'
            : 'Limit məlum deyil';
  const amount = used == null ? UNKNOWN : limit ? `${format(used)} / ${format(limit)}` : format(used);
  const fill = used != null && limit ? Math.min(100, Math.max(0, (used / limit) * 100)) : 0;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-body-sm font-semibold text-text-700">{label}</span>
        <span className="text-body-sm text-text-500 tabular-nums">{amount}</span>
      </div>
      <div
        {...(percent
          ? {
              role: 'meter',
              'aria-label': label,
              'aria-valuemin': 0,
              'aria-valuemax': 100,
              'aria-valuenow': Math.round(fill),
              'aria-valuetext': `${amount}, ${percent}. ${note}`,
            }
          : { 'aria-hidden': true })}
        className="h-2.5 w-full overflow-hidden rounded-full bg-border"
      >
        <div
          className={`h-full w-full rounded-full transition-[clip-path] duration-300 ease-out motion-reduce:transition-none ${LEVEL_FILL[level]}`}
          style={{ clipPath: `inset(0 ${100 - fill}% 0 0 round 9999px)` }}
        />
      </div>
      <p
        className={`flex items-center gap-1.5 text-caption ${
          level === 'critical' ? 'font-semibold text-error' : level === 'warning' ? 'font-semibold text-sand-text' : 'text-text-500'
        }`}
      >
        {level === 'critical' && <OctagonAlert size={14} aria-hidden className="shrink-0" />}
        {level === 'warning' && <AlertTriangle size={14} aria-hidden className="shrink-0" />}
        <span>
          {percent && <span className="tabular-nums">{percent} · </span>}
          {note}
        </span>
      </p>
    </div>
  );
}

/** Label and value pairs in a wrapping grid. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-3">{children}</dl>;
}

export function Fact({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-sm border border-border-soft px-4 py-3">
      <dt className="text-caption text-text-500">{label}</dt>
      <dd className="text-body font-semibold text-text-900 [overflow-wrap:anywhere]">
        {value}
        {note && <span className="block text-caption font-normal text-text-500">{note}</span>}
      </dd>
    </div>
  );
}

export function SectionSkeleton({ className }: { className: string }) {
  return (
    <div>
      <span className="sr-only" role="status">
        Yüklənir…
      </span>
      <Skeleton className={`w-full ${className}`} />
    </div>
  );
}
