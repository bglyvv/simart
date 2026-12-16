import { useRef, type KeyboardEvent } from 'react';

/** Simple horizontal tab strip — active tab reads via a subtle neutral
 *  underline/background, not color (DESIGN_SYSTEM.md §7: never color-only).
 *  A real tablist: only the active tab is in the Tab order, and the arrow
 *  keys (plus Home/End) move between tabs and select them.
 *  `idPrefix` + the tab key give each tab an id (`${idPrefix}-tab-${key}`);
 *  label your panel with `aria-labelledby` pointing at it if you like. */
export default function Tabs<T extends string>({
  tabs,
  active,
  onChange,
  ariaLabel,
  idPrefix,
}: {
  tabs: { key: T; label: string }[];
  active: T;
  onChange: (key: T) => void;
  ariaLabel?: string;
  idPrefix?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = tabs.findIndex((t) => t.key === active);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].key);
    listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className="flex gap-1 overflow-x-auto border-b border-border"
    >
      {tabs.map((tab) => {
        const selected = active === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={idPrefix ? `${idPrefix}-tab-${tab.key}` : undefined}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.key)}
            className={`focus-ring-inset shrink-0 border-b-2 px-4 py-3 text-body-sm font-semibold transition-colors ${
              selected ? 'border-primary text-text-900' : 'border-transparent text-text-500 hover:text-text-700'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
