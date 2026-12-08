import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';

/** An "i" button that shows an explanation in a small popover: on hover
 *  (mouse), focus (keyboard) and tap (touch toggles it). Escape or a tap
 *  outside closes it. For longer text than `Tooltip` (left-aligned, wider,
 *  any content). `align` picks which edge of the button the popover lines up
 *  with; it's then nudged to stay 16px inside the screen on any width. */
export default function InfoTip({
  children,
  label = 'Məlumat',
  align = 'start',
  size = 16,
  className = '',
}: {
  children: ReactNode;
  label?: string;
  align?: 'start' | 'center' | 'end';
  size?: number;
  className?: string;
}) {
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const open = pinned || hover;
  const [left, setLeft] = useState<number | null>(null);

  // place the popover by `align`, then clamp it inside the viewport
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const width = Math.min(320, vw - 32);
    const wanted = align === 'start' ? 0 : align === 'end' ? box.width - width : (box.width - width) / 2;
    setLeft(Math.min(Math.max(wanted, 16 - box.left), vw - 16 - width - box.left));
  }, [open, align]);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setPinned(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [pinned]);

  return (
    <span
      ref={ref}
      className={`relative inline-flex ${className}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned((v) => !v)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        className={`flex items-center justify-center rounded-full text-primary transition-colors hover:text-text-900 focus-visible:outline-2 focus-visible:outline-primary ${
          open ? 'text-text-900' : ''
        }`}
      >
        <Info size={size} />
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          style={{ left: left ?? 0, visibility: left === null ? 'hidden' : undefined }}
          className="absolute top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl bg-text-900 px-4 py-3 text-left text-caption font-medium normal-case leading-relaxed tracking-normal text-white shadow-soft"
        >
          {children}
        </span>
      )}
    </span>
  );
}
