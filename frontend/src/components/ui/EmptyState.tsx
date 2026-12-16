import type { ReactNode } from 'react';

/** A list or panel with nothing in it yet: an icon, a title, one line of
 *  text and an optional action (usually a `<Button size="sm">`). The icon is
 *  a ReactNode, e.g. `<Inbox size={22} />` (lucide) or `<Icon name="…" />`. */
export default function EmptyState({
  icon,
  title,
  text,
  action,
  className = '',
  compact = false,
}: {
  icon?: ReactNode;
  title: string;
  text?: ReactNode;
  action?: ReactNode;
  className?: string;
  /** Less padding, for a small card. */
  compact?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-2 py-6' : 'gap-3 py-10'} ${className}`}>
      {icon && (
        <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-surface-alt text-primary">
          {icon}
        </span>
      )}
      <p className="font-display text-body font-semibold text-text-900">{title}</p>
      {text && <p className="max-w-sm text-body-sm text-text-500">{text}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
