import { useId } from 'react';

/** An on/off switch: `role="switch"` with `aria-checked`, a 44×24 track and
 *  a knob moved by `transform` (never `left`), 180ms ease-out. With `label`
 *  (and optional `hint`) it renders the text beside it and the whole row is
 *  clickable; without one, pass `aria-label`. */
export default function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled = false,
  tone = 'primary',
  className = '',
  'aria-label': ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  hint?: string;
  disabled?: boolean;
  /** Track colour when on. ExamEditor and ChatModals used green ("success"). */
  tone?: 'primary' | 'success';
  className?: string;
  'aria-label'?: string;
}) {
  const id = useId();
  const on = tone === 'success' ? 'bg-success' : 'bg-primary';

  const control = (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label ? undefined : ariaLabel}
      aria-labelledby={label ? `${id}-label` : undefined}
      aria-describedby={hint ? `${id}-hint` : undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`focus-ring relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-[180ms] ease-out disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? on : 'bg-text-400/50'
      }`}
    >
      <span
        aria-hidden
        className={`absolute left-0.5 size-5 rounded-full bg-white shadow-soft transition-transform duration-[180ms] ease-out ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  );

  if (!label) return <span className={`inline-flex ${className}`}>{control}</span>;

  return (
    <div className={`flex items-start gap-3 ${className}`}>
      <span className="mt-0.5 inline-flex">{control}</span>
      <span className="flex min-w-0 flex-col">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className={`text-body-sm font-medium text-text-900 ${disabled ? '' : 'cursor-pointer'}`}
        >
          {label}
        </label>
        {hint && (
          <span id={`${id}-hint`} className="text-caption text-text-500">
            {hint}
          </span>
        )}
      </span>
    </div>
  );
}
