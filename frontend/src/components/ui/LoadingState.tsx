import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

/** "Yüklənir…" with a small spinner, in readable text-500 (not text-400).
 *  Renders nothing for the first `delay` ms (300 by default), so a fast load
 *  doesn't flash it. For a known final size, prefer `<Skeleton>` so the
 *  space is reserved. */
export default function LoadingState({
  label = 'Yüklənir…',
  delay = 300,
  className = '',
  inline = false,
}: {
  label?: string;
  delay?: number;
  className?: string;
  /** Left-aligned, no padding — for a line inside a card or list. */
  inline?: boolean;
}) {
  const [visible, setVisible] = useState(delay <= 0);
  useEffect(() => {
    if (delay <= 0) return;
    const t = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(t);
  }, [delay]);

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center gap-2 text-body-sm text-text-500 ${inline ? '' : 'justify-center py-8'} ${className}`}
    >
      {visible && (
        <>
          <Loader2 size={16} aria-hidden className="shrink-0 animate-spin motion-reduce:animate-none" />
          <span>{label}</span>
        </>
      )}
    </div>
  );
}
