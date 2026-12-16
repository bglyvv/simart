import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type SelectGroup = {
  label: string;
  options: SelectOption[];
};

type SelectSize = 'sm' | 'md' | 'lg';

export type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  /** Flat options, or groups (rendered with a small heading each). */
  options: Array<SelectOption | SelectGroup>;
  /** Shown (muted) when no option matches `value`. Without it, the first
   *  option is shown, like a native <select>. */
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  /** Submits the value with a surrounding <form> (hidden input). */
  name?: string;
  required?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Extra classes for the trigger button (width, margins). */
  className?: string;
  /** Stretch to the container's width (default). Pass false for inline
   *  selects and give a width through className. */
  fullWidth?: boolean;
  /** "default" matches Input (rounded-sm, 1px border); "bold" matches the
   *  older forms whose inputs are `rounded-xl border-2`. */
  variant?: 'default' | 'bold';
  /** sm = h-9 compact rows, md = h-11 (most forms), lg = h-12 (matches Input). */
  size?: SelectSize;
};

const SIZE_CLASS: Record<SelectSize, string> = {
  sm: 'h-9 pl-3 pr-2 text-caption',
  md: 'h-11 pl-3 pr-2.5 text-body-sm',
  lg: 'h-12 pl-4 pr-3 text-body',
};

const MAX_LIST_HEIGHT = 288;
const EDGE = 8;
const TYPEAHEAD_RESET_MS = 600;

function isGroup(o: SelectOption | SelectGroup): o is SelectGroup {
  return (o as SelectGroup).options !== undefined;
}

function sizeOf(o: SelectOption | SelectGroup): number {
  return isGroup(o) ? o.options.length : 1;
}

/** Text used for type-ahead: lower-cased in Azerbaijani rules (İ→i, I→ı),
 *  with leading emoji/punctuation dropped so "🦁 Aysel" matches "a". */
function searchText(label: string): string {
  return label.replace(/^[^\p{L}\p{N}]+/u, '').toLocaleLowerCase('az');
}

/** The app's dropdown: a button that opens a listbox in a portal, so modals
 *  and scroll containers never clip it. Follows the WAI-ARIA "select-only
 *  combobox" pattern: focus stays on the button, the active option is
 *  announced through aria-activedescendant. */
export default function Select({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  id,
  name,
  required,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  className = '',
  size = 'md',
  fullWidth = true,
  variant = 'default',
}: SelectProps) {
  const reactId = useId();
  const listId = `${reactId}-list`;
  const optionId = (i: number) => `${reactId}-opt-${i}`;

  const flat = useMemo(() => options.flatMap((o) => (isGroup(o) ? o.options : [o])), [options]);
  // Index of each entry's first option in `flat`.
  const starts = useMemo(
    () => options.reduce<number[]>((acc, _o, k) => [...acc, k === 0 ? 0 : acc[k - 1] + sizeOf(options[k - 1])], []),
    [options],
  );
  const selectedIndex = flat.findIndex((o) => o.value === value);
  const shown = selectedIndex >= 0 ? flat[selectedIndex] : placeholder === undefined ? flat[0] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typeahead = useRef({ text: '', at: 0 });

  // A role="combobox" button doesn't take its name from a wrapping <label>,
  // so when no aria-label is given, point aria-labelledby at the label's own
  // text (the call sites wrap selects in <label><span>Text</span>…</label>).
  const [autoLabelId, setAutoLabelId] = useState<string | undefined>();
  useLayoutEffect(() => {
    if (ariaLabel || ariaLabelledBy) return;
    const trigger = triggerRef.current;
    const label = trigger?.closest('label');
    if (!trigger || !label) return;
    const text = [...label.children].find((c) => !c.contains(trigger) && c.textContent?.trim()) ?? label;
    if (!text.id) text.id = `${reactId}-label`;
    setAutoLabelId(text.id);
  }, [ariaLabel, ariaLabelledBy, reactId]);
  const labelledBy = ariaLabelledBy ?? (ariaLabel ? undefined : autoLabelId);

  const enabledIndex = useCallback(
    (from: number, step: 1 | -1) => {
      for (let i = from; i >= 0 && i < flat.length; i += step) if (!flat[i].disabled) return i;
      return -1;
    },
    [flat],
  );
  const firstEnabled = () => enabledIndex(0, 1);
  const lastEnabled = () => enabledIndex(flat.length - 1, -1);

  function openList(at?: number) {
    if (disabled || flat.length === 0) return;
    const start = at ?? (selectedIndex >= 0 && !flat[selectedIndex].disabled ? selectedIndex : firstEnabled());
    setActive(start);
    setOpen(true);
  }

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  function choose(i: number) {
    const opt = flat[i];
    if (!opt || opt.disabled) return;
    if (opt.value !== value) onChange(opt.value);
    close(true);
  }

  /** Finds the next option whose text starts with what was typed. Typing
   *  the same letter again cycles through the matches. */
  function matchTypeahead(key: string, from: number): number {
    const now = Date.now();
    const t = typeahead.current;
    t.text = now - t.at > TYPEAHEAD_RESET_MS ? key : t.text + key;
    t.at = now;
    const query = t.text.toLocaleLowerCase('az');
    const cycling = query.length > 1 && [...query].every((c) => c === query[0]);
    const needle = cycling ? query[0] : query;
    const startAt = cycling || query.length === 1 ? from + 1 : Math.max(from, 0);
    for (let k = 0; k < flat.length; k++) {
      const i = (startAt + k) % flat.length;
      if (!flat[i].disabled && searchText(flat[i].label).startsWith(needle)) return i;
    }
    return -1;
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;

    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openList();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        openList(e.key === 'Home' ? firstEnabled() : lastEnabled());
      } else if (printable) {
        // Like a native select: typing while closed picks the match directly.
        const i = matchTypeahead(e.key, selectedIndex);
        if (i >= 0 && flat[i].value !== value) onChange(flat[i].value);
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        const next = enabledIndex(active + 1, 1);
        if (next >= 0) setActive(next);
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        const prev = enabledIndex(active - 1, -1);
        if (prev >= 0) setActive(prev);
        break;
      }
      case 'Home':
      case 'PageUp':
        e.preventDefault();
        setActive(firstEnabled());
        break;
      case 'End':
      case 'PageDown':
        e.preventDefault();
        setActive(lastEnabled());
        break;
      case 'Enter':
        e.preventDefault();
        choose(active);
        break;
      case ' ':
        e.preventDefault();
        // A space in the middle of a type-ahead word is part of the word.
        if (Date.now() - typeahead.current.at < TYPEAHEAD_RESET_MS && typeahead.current.text) {
          const i = matchTypeahead(' ', active);
          if (i >= 0) setActive(i);
        } else {
          choose(active);
        }
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
      default:
        if (printable) {
          const i = matchTypeahead(e.key, active);
          if (i >= 0) setActive(i);
        }
    }
  }

  // Position the popup under (or above) the trigger, width-matched and kept
  // inside the screen. Mutates the list's style directly: it runs on every
  // scroll/resize and must not re-render the page.
  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const list = listRef.current;
    if (!trigger || !list) return;
    const r = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (r.bottom < 0 || r.top > vh) {
      setOpen(false);
      return;
    }
    const width = Math.min(Math.max(r.width, 160), vw - EDGE * 2);
    list.style.width = `${width}px`;
    list.style.maxHeight = '';
    const natural = Math.min(list.scrollHeight, MAX_LIST_HEIGHT);
    const below = vh - r.bottom - EDGE - 4;
    const above = r.top - EDGE - 4;
    const up = below < natural && above > below;
    const maxH = Math.max(Math.min(MAX_LIST_HEIGHT, up ? above : below), 96);
    list.style.maxHeight = `${maxH}px`;
    const height = Math.min(natural, maxH);
    list.style.top = `${up ? r.top - 4 - height : r.bottom + 4}px`;
    list.style.left = `${Math.min(Math.max(r.left, EDGE), vw - EDGE - width)}px`;
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place, flat.length]);

  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if (listRef.current && e.target instanceof Node && listRef.current.contains(e.target)) return;
      place();
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || listRef.current?.contains(t)) return;
      close(false);
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, place, close]);

  // Keep the active option in view while moving with the keyboard.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(`${reactId}-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, reactId]);

  const renderOption = (o: SelectOption, i: number) => {
    const isSelected = i === selectedIndex;
    return (
      <li
        key={`${i}-${o.value}`}
        id={optionId(i)}
        role="option"
        aria-selected={isSelected}
        aria-disabled={o.disabled || undefined}
        // Keep focus on the trigger (aria-activedescendant pattern).
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={() => !o.disabled && i !== active && setActive(i)}
        onClick={() => choose(i)}
        className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-[8px] px-3 py-2 text-body-sm ${
          o.disabled ? 'cursor-not-allowed text-text-400' : isSelected ? 'font-semibold text-primary' : 'text-text-900'
        } ${i === active && !o.disabled ? 'bg-surface-alt' : ''}`}
      >
        <span className="min-w-0 flex-1 break-words">{o.label}</span>
        {isSelected && <Check size={16} className="shrink-0 text-primary" aria-hidden />}
      </li>
    );
  };

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      id={id}
      role="combobox"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-required={required || undefined}
      disabled={disabled}
      onClick={() => (open ? close(true) : openList())}
      onKeyDown={onKeyDown}
      className={`flex min-w-0 items-center gap-2 ${variant === 'bold' ? 'rounded-xl border-2' : 'rounded-sm border'} bg-surface text-left text-text-900 outline-none transition-[border-color,box-shadow] duration-[140ms] ease-out focus-visible:shadow-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-60 ${
        open ? 'border-primary' : 'border-border hover:border-text-400 focus:border-primary'
      } ${fullWidth ? 'w-full' : ''} ${SIZE_CLASS[size]} ${className}`}
    >
      <span className={`min-w-0 flex-1 truncate ${shown ? '' : 'text-text-400'}`}>{shown ? shown.label : placeholder}</span>
      <ChevronDown
        size={size === 'sm' ? 15 : 18}
        aria-hidden
        className={`shrink-0 text-text-400 transition-transform ${open ? 'rotate-180 text-primary' : ''}`}
      />
    </button>
  );

  return (
    <>
      {required ? (
        // The invisible required input covers the trigger, so the browser's
        // "please select" bubble points at it; focus goes to the button.
        <div className={`relative ${fullWidth ? 'w-full' : 'inline-flex'}`}>
          {trigger}
          <input
            tabIndex={-1}
            aria-hidden
            name={name}
            value={selectedIndex >= 0 ? value : ''}
            required
            onChange={() => {}}
            onFocus={() => triggerRef.current?.focus()}
            className="pointer-events-none absolute inset-0 size-full opacity-0"
          />
        </div>
      ) : (
        trigger
      )}
      {name !== undefined && !required && <input type="hidden" name={name} value={value} />}
      {open &&
        createPortal(
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabel ? undefined : labelledBy}
            tabIndex={-1}
            style={{ position: 'fixed', top: 0, left: 0 }}
            className="scrollbar-thin z-[70] overflow-y-auto overscroll-contain rounded-sm border border-border bg-surface p-1 shadow-float"
          >
            {options.map((o, gi) =>
              isGroup(o) ? (
                <li key={`g-${gi}`} role="presentation">
                  <p className="px-3 pb-1 pt-2 text-caption font-bold uppercase tracking-wide text-text-400">{o.label}</p>
                  <ul role="group" aria-label={o.label}>
                    {o.options.map((opt, k) => renderOption(opt, starts[gi] + k))}
                  </ul>
                </li>
              ) : (
                renderOption(o, starts[gi])
              ),
            )}
          </ul>,
          document.body,
        )}
    </>
  );
}
