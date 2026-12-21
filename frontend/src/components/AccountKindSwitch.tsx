import { useId, useImperativeHandle, useRef, type KeyboardEvent, type Ref } from 'react';
import type { AccountKind } from '../lib/identityService';

const OPTIONS: { value: AccountKind; label: string }[] = [
  { value: 'child', label: 'Uşaq' },
  { value: 'parent', label: 'Valideyn' },
];

/** Lets a form move focus to the switch (e.g. after «Əvvəlcə … seçin»). */
export type AccountKindSwitchHandle = { focus: () => void };

/** The "Uşaq | Valideyn" slider at the top of the login, signup and forgot
 *  password forms. A radiogroup: arrow keys (and Home/End) move the choice,
 *  Space/Enter pick the focused option, Tab enters and leaves it on the
 *  selected option (the first one while nothing is picked). With nothing
 *  picked, ArrowRight/Down picks the option after the focused one and
 *  ArrowLeft/Up the focused one itself, so from «Uşaq» right gives
 *  «Valideyn» and left gives «Uşaq». The thumb slides with a transform only,
 *  so it stays smooth and respects reduced motion. */
export default function AccountKindSwitch({
  value,
  onChange,
  label = 'Hesab növü',
  labelledBy,
  className = '',
  ref,
}: {
  /** `null`: nothing picked yet (an invite link opened while logged out). */
  value: AccountKind | null;
  onChange: (kind: AccountKind) => void;
  label?: string;
  /** Id of a visible heading that already says what `label` would (e.g.
   *  signup's «Kim qeydiyyatdan keçir?»): used instead of the hidden label,
   *  so a screen reader doesn't read the same words twice. */
  labelledBy?: string;
  className?: string;
  ref?: Ref<AccountKindSwitchHandle>;
}) {
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = OPTIONS.findIndex((o) => o.value === value);

  useImperativeHandle(ref, () => ({ focus: () => refs.current[Math.max(index, 0)]?.focus() }), [index]);

  /** The option that has focus, or the tabbable one when focus is elsewhere. */
  function focusedIndex(): number {
    const i = refs.current.findIndex((el) => el && el === document.activeElement);
    return i >= 0 ? i : Math.max(index, 0);
  }

  function move(to: number) {
    const next = (to + OPTIONS.length) % OPTIONS.length;
    onChange(OPTIONS[next].value);
    refs.current[next]?.focus();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      move((index < 0 ? focusedIndex() : index) + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(index < 0 ? focusedIndex() : index - 1);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      move(focusedIndex());
    } else if (e.key === 'Home') {
      e.preventDefault();
      move(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      move(OPTIONS.length - 1);
    }
  }

  return (
    <div className={className}>
      {!labelledBy && (
        <span id={labelId} className="sr-only">
          {label}
        </span>
      )}
      <div
        role="radiogroup"
        aria-labelledby={labelledBy ?? labelId}
        onKeyDown={onKeyDown}
        className="relative grid grid-cols-2 rounded-full border border-border bg-surface-alt p-1"
      >
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-primary shadow-soft transition-transform duration-[350ms] ease-out motion-reduce:transition-none ${
            index < 0 ? 'opacity-0' : ''
          }`}
          style={{ transform: `translateX(${Math.max(index, 0) * 100}%)` }}
        />
        {OPTIONS.map((o, i) => {
          const selected = o.value === value;
          return (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected || (index < 0 && i === 0) ? 0 : -1}
              onClick={() => onChange(o.value)}
              className={`focus-ring relative z-10 min-h-11 rounded-full px-4 text-body font-semibold transition-colors duration-200 ${
                selected ? 'text-white' : 'text-text-700 hover:text-text-900'
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
