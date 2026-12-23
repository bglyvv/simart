import type { ButtonHTMLAttributes, ReactNode } from 'react';

/** The toolbar's icon-only button: 40px, 44px on touch screens. The label is
 *  its accessible name and its tooltip. */
export default function IconButton({
  label,
  children,
  className = '',
  ...rest
}: { label: string; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`press focus-ring-inset flex size-10 shrink-0 items-center justify-center rounded-sm text-text-700 hover:bg-surface-alt hover:text-text-900 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:size-11 ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
