import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
  /** Kept in the list while searching (e.g. "Seçilməyib", "Digər"). */
  sticky?: boolean;
};

export type SelectGroup = {
  label: string;
  options: SelectOption[];
  /** Extra words the search also matches this group by (e.g. the rayons of
   *  Naxçıvan MR answer to "Naxçıvan MR"). Never shown. */
  keywords?: string;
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
  /** Marks the trigger invalid (red border, like Input) after a failed submit. */
  'aria-invalid'?: boolean;
  /** Links the trigger to a hint or error text. */
  'aria-describedby'?: string;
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
  /** Adds a search box at the top of the popup that filters the options by
   *  word prefixes (diacritics-insensitive: "seki" finds "Şəki"). For long
   *  lists where type-ahead on the first letter isn't enough. */
  searchable?: boolean;
  /** Placeholder and accessible name of the search box. */
  searchPlaceholder?: string;
  /** At most this many matches are kept (sticky ones always). Unlimited by
   *  default: the searchable list is virtualized, so every option stays
   *  reachable by scrolling. */
  searchLimit?: number;
  /** Called when the popup opens and when its search box takes focus (e.g.
   *  to start loading the options). */
  onOpen?: () => void;
};

const SIZE_CLASS: Record<SelectSize, string> = {
  sm: 'h-9 pl-3 pr-2 text-caption',
  md: 'h-11 pl-3 pr-2.5 text-body-sm',
  lg: 'h-12 pl-4 pr-3 text-body',
};

const MAX_LIST_HEIGHT = 288;
const EDGE = 8;
const MAX_SEARCH_POPUP_HEIGHT = 360;
const TYPEAHEAD_RESET_MS = 600;
const DEFAULT_SEARCH_LIMIT = Number.POSITIVE_INFINITY;
/** Virtual list (searchable mode): estimated row heights until measured,
 *  and how far beyond the visible area rows are rendered. */
const OPTION_EST = 40;
const HEADER_EST = 30;
const OVERSCAN_PX = 320;

function isGroup(o: SelectOption | SelectGroup): o is SelectGroup {
  return (o as SelectGroup).options !== undefined;
}

/** The options in order, with each one's group label (null at top level). */
function flatten(list: Array<SelectOption | SelectGroup>): { options: SelectOption[]; groups: Array<string | null> } {
  const options: SelectOption[] = [];
  const groups: Array<string | null> = [];
  for (const o of list) {
    if (isGroup(o)) {
      for (const opt of o.options) {
        options.push(opt);
        groups.push(o.label);
      }
    } else {
      options.push(o);
      groups.push(null);
    }
  }
  return { options, groups };
}

/** Where `value` is in a flattened list: the copy in the group the user
 *  picked it from (the same name can sit in two groups), else the first. */
function indexOfValue(
  list: { options: SelectOption[]; groups: Array<string | null> },
  value: string,
  picked: { value: string; group: string | null } | null,
): number {
  if (picked && picked.value === value) {
    const i = list.options.findIndex((o, k) => o.value === value && list.groups[k] === picked.group);
    if (i >= 0) return i;
  }
  return list.options.findIndex((o) => o.value === value);
}

function sizeOf(o: SelectOption | SelectGroup): number {
  return isGroup(o) ? o.options.length : 1;
}

/** Text used for type-ahead: lower-cased in Azerbaijani rules (İ→i, I→ı),
 *  with leading emoji/punctuation dropped so "🦁 Aysel" matches "a". */
function searchText(label: string): string {
  return label.replace(/^[^\p{L}\p{N}]+/u, '').toLocaleLowerCase('az');
}

/** Lower-cased, diacritics folded (ə→e, ı→i, ş→s…), punctuation as spaces,
 *  split into words. Used by the searchable mode on both sides. */
function searchWords(text: string): string[] {
  return text
    .toLocaleLowerCase('az')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ə/g, 'e')
    .replace(/ı/g, 'i')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

type Filtered = { options: Array<SelectOption | SelectGroup>; truncated: boolean; matches: number };

/** The options whose label (or group label/keywords) has, for every query
 *  word, a word starting with it. Each query word scores 3 for a whole word
 *  of the option's own label ("6" → "6 nömrəli", not "60 nömrəli"), 2 for a
 *  prefix of one, 1 for a whole group word and 0 for a group-word prefix, so
 *  an option named by the query beats one only found through its group.
 *  Groups are ordered by their best match, then by how many options match,
 *  then by their original order. Sticky options always stay where they were;
 *  at most `limit` others are kept, best first. */
function filterOptions(
  options: Array<SelectOption | SelectGroup>,
  query: string,
  limit: number,
  wordsOf: (label: string) => string[],
): Filtered {
  const needles = searchWords(query);
  /** -1: no match; otherwise the summed per-word score (see above). */
  const score = (o: SelectOption, groupText: string | null): number => {
    if (needles.length === 0) return 0;
    const words = wordsOf(o.label);
    const groupWords = groupText ? wordsOf(groupText) : null;
    let total = 0;
    for (const n of needles) {
      if (words.includes(n)) total += 3;
      else if (words.some((w) => w.startsWith(n))) total += 2;
      else if (groupWords?.includes(n)) total += 1;
      else if (!groupWords?.some((w) => w.startsWith(n))) return -1;
    }
    return total;
  };
  type Segment = {
    group: string | null;
    head: SelectOption[];
    tail: SelectOption[];
    hits: Array<{ o: SelectOption; s: number }>;
    best: number;
    at: number;
  };
  /** Filters and ranks one list, keeping its sticky entries at the ends. */
  const segment = (list: SelectOption[], group: string | null, at: number, groupText: string | null = group): Segment => {
    const seg: Segment = { group, head: [], tail: [], hits: [], best: -1, at };
    const ranked: Array<{ o: SelectOption; s: number; i: number }> = [];
    list.forEach((o, i) => {
      if (o.sticky) {
        (ranked.length === 0 ? seg.head : seg.tail).push(o);
        return;
      }
      const sc = score(o, groupText);
      if (sc >= 0) ranked.push({ o, s: sc, i });
    });
    ranked.sort((a, b) => b.s - a.s || a.i - b.i);
    seg.hits = ranked;
    seg.best = ranked.length ? ranked[0].s : -1;
    return seg;
  };
  const segments: Segment[] = [];
  let pending: SelectOption[] = [];
  const flush = () => {
    if (pending.length) segments.push(segment(pending, null, segments.length));
    pending = [];
  };
  for (const o of options) {
    if (isGroup(o)) {
      flush();
      segments.push(segment(o.options, o.label, segments.length, o.keywords ? `${o.label} ${o.keywords}` : o.label));
    } else {
      pending.push(o);
    }
  }
  flush();

  // Groups swap places among themselves by best match, then match count;
  // top-level lists stay put.
  const groupSlots = segments.filter((g) => g.group !== null);
  const rankedGroups =
    needles.length === 0
      ? groupSlots
      : [...groupSlots].sort((a, b) => b.best - a.best || b.hits.length - a.hits.length || a.at - b.at);
  let g = 0;
  const ordered = segments.map((seg) => (seg.group === null ? seg : rankedGroups[g++]));

  // The limit goes to the best matches first, wherever they are.
  const keep = new Set<SelectOption>();
  const all = ordered.flatMap((seg, k) => seg.hits.map((h, i) => ({ o: h.o, s: h.s, k, i })));
  const matches = all.length;
  if (matches > limit) {
    all.sort((a, b) => b.s - a.s || a.k - b.k || a.i - b.i);
  }
  for (const h of all.slice(0, limit)) keep.add(h.o);

  const out: Array<SelectOption | SelectGroup> = [];
  for (const seg of ordered) {
    const inner = [...seg.head, ...seg.hits.filter((h) => keep.has(h.o)).map((h) => h.o), ...seg.tail];
    if (seg.group === null) out.push(...inner);
    else if (inner.length > 0) out.push({ label: seg.group, options: inner });
  }
  return { options: out, truncated: matches > limit, matches };
}

/** Where the highlight starts after a search: a sticky entry («Digər»,
 *  «Seçilməyib») whose own label the query names, when nothing else does or
 *  the query is at least 3 letters; otherwise the first real match. -1 when
 *  only unmatched sticky entries are left, so Enter on "no results" picks
 *  nothing. */
function searchStart(list: SelectOption[], query: string, wordsOf: (label: string) => string[]): number {
  const needles = searchWords(query);
  const real = list.findIndex((o) => !o.disabled && !o.sticky);
  if (needles.length === 0) return real;
  const sticky = list.findIndex(
    (o) => o.sticky && !o.disabled && needles.every((n) => wordsOf(o.label).some((w) => w.startsWith(n))),
  );
  if (sticky >= 0 && (real < 0 || needles.join('').length >= 3)) return sticky;
  return real;
}

type Row = { kind: 'header'; key: string; label: string } | { kind: 'option'; key: string; option: SelectOption; index: number };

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
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  className = '',
  size = 'md',
  fullWidth = true,
  variant = 'default',
  searchable = false,
  searchPlaceholder = 'Axtar…',
  searchLimit = DEFAULT_SEARCH_LIMIT,
  onOpen,
}: SelectProps) {
  const reactId = useId();
  const listId = `${reactId}-list`;
  const optionId = (i: number) => `${reactId}-opt-${i}`;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** The positioned popup: the listbox itself, or (searchable) its wrapper. */
  const popupRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typeahead = useRef({ text: '', at: 0 });

  // Folded words per label, computed once per label.
  const [wordCache] = useState(() => new Map<string, string[]>());
  const wordsOf = useCallback(
    (label: string) => {
      let w = wordCache.get(label);
      if (!w) wordCache.set(label, (w = searchWords(label)));
      return w;
    },
    [wordCache],
  );
  const filtered = useMemo<Filtered | null>(
    () => (searchable ? filterOptions(options, query, searchLimit, wordsOf) : null),
    [searchable, options, query, searchLimit, wordsOf],
  );
  // What the popup shows: every option, or the search's matches.
  const visible = filtered ? filtered.options : options;

  const allFlat = useMemo(() => options.flatMap((o) => (isGroup(o) ? o.options : [o])), [options]);
  const flatList = useMemo(() => flatten(visible), [visible]);
  const flat = flatList.options;
  /** The group the current value was picked from in this session, so a name
   *  found in two groups stays selected in the right one. Never stored. */
  const [picked, setPicked] = useState<{ value: string; group: string | null } | null>(null);
  // Index of each entry's first option in `flat`.
  const starts = useMemo(
    () => visible.reduce<number[]>((acc, _o, k) => [...acc, k === 0 ? 0 : acc[k - 1] + sizeOf(visible[k - 1])], []),
    [visible],
  );
  const selectedIndex = indexOfValue(flatList, value, picked);

  // --- Virtual list (searchable mode) -------------------------------------
  // Long lists (every school in the country) render only the rows near the
  // visible area, between two spacers. Row heights start as estimates and
  // are measured with a ResizeObserver once a row has been rendered.
  const listRef = useRef<HTMLUListElement | null>(null);
  const [heights, setHeights] = useState<Map<string, number>>(() => new Map());
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(MAX_SEARCH_POPUP_HEIGHT);
  const [ro] = useState(() =>
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          const found: Array<[string, number]> = [];
          for (const e of entries) {
            const el = e.target as HTMLElement;
            if (el.dataset.vlist !== undefined) setViewH(el.clientHeight);
            else if (el.dataset.vkey) found.push([el.dataset.vkey, el.offsetHeight]);
          }
          if (found.length === 0) return;
          setHeights((prev) => {
            if (found.every(([k, h]) => h === 0 || prev.get(k) === h)) return prev;
            const next = new Map(prev);
            for (const [k, h] of found) if (h > 0) next.set(k, h);
            return next;
          });
        }),
  );
  useEffect(() => () => ro?.disconnect(), [ro]);
  const observeRow = useCallback(
    (el: HTMLElement | null) => {
      if (!el || !ro) return;
      ro.observe(el);
      return () => ro.unobserve(el);
    },
    [ro],
  );
  const rows = useMemo<Row[]>(() => {
    if (!searchable) return [];
    const out: Row[] = [];
    visible.forEach((o, k) => {
      if (isGroup(o)) {
        out.push({ kind: 'header', key: `h\u0000${o.label}`, label: o.label });
        o.options.forEach((opt, j) =>
          out.push({ kind: 'option', key: `o\u0000${o.label}\u0000${opt.value}`, option: opt, index: starts[k] + j }),
        );
      } else {
        out.push({ kind: 'option', key: `o\u0000${o.value}`, option: o, index: starts[k] });
      }
    });
    return out;
  }, [searchable, visible, starts]);
  const layout = useMemo(() => {
    const offs = new Array<number>(rows.length + 1);
    offs[0] = 0;
    const rowOf = new Map<number, number>();
    rows.forEach((r, i) => {
      offs[i + 1] = offs[i] + (heights.get(r.key) ?? (r.kind === 'header' ? HEADER_EST : OPTION_EST));
      if (r.kind === 'option') rowOf.set(r.index, i);
    });
    return { offs, rowOf };
  }, [rows, heights]);
  /** First row ending below `y`. */
  const rowAt = (y: number) => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (layout.offs[mid + 1] > y) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const firstRow = searchable ? rowAt(scrollTop - OVERSCAN_PX) : 0;
  const endRow = searchable ? Math.min(rows.length, rowAt(scrollTop + viewH + OVERSCAN_PX) + 1) : 0;
  const layoutRef = useRef(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  const selectedInAll = allFlat.findIndex((o) => o.value === value);
  const shown = selectedInAll >= 0 ? allFlat[selectedInAll] : placeholder === undefined ? allFlat[0] : undefined;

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

  /** Opens the popup. `edge` (Home/End on the closed trigger) starts on the
   *  first or last option instead of the selected one. */
  function openList(edge?: 'first' | 'last', initialQuery = '') {
    if (disabled || allFlat.length === 0) return;
    if (searchable) {
      // The popup opens on the whole list (or on what was typed to open it).
      const all = filterOptions(options, initialQuery, searchLimit, wordsOf);
      const allList = flatten(all.options);
      const allVisible = allList.options;
      const firstOpen = allVisible.findIndex((o) => !o.disabled);
      let start: number;
      if (initialQuery) start = searchStart(allVisible, initialQuery, wordsOf);
      else if (edge === 'first') start = firstOpen;
      else if (edge === 'last') start = allVisible.findLastIndex((o) => !o.disabled);
      else {
        const sel = indexOfValue(allList, value, picked);
        start = sel >= 0 && !allVisible[sel].disabled ? sel : firstOpen;
      }
      setQuery(initialQuery);
      setActive(start);
      setOpen(true);
      onOpen?.();
      return;
    }
    const at = edge === 'first' ? firstEnabled() : edge === 'last' ? lastEnabled() : undefined;
    const start = at ?? (selectedIndex >= 0 && !flat[selectedIndex].disabled ? selectedIndex : firstEnabled());
    setActive(start);
    setOpen(true);
    onOpen?.();
  }

  function changeQuery(q: string) {
    setQuery(q);
    const nextList = flatten(filterOptions(options, q, searchLimit, wordsOf).options);
    const next = nextList.options;
    if (q.trim()) {
      setActive(searchStart(next, q, wordsOf));
    } else {
      const sel = indexOfValue(nextList, value, picked);
      setActive(sel >= 0 && !next[sel].disabled ? sel : next.findIndex((o) => !o.disabled));
    }
  }

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setScrollTop(0);
    if (refocus) triggerRef.current?.focus();
  }, []);

  // Searchable: the search box takes focus while the popup is open.
  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
  }, [open, searchable]);

  function choose(i: number) {
    const opt = flat[i];
    if (!opt || opt.disabled) return;
    setPicked({ value: opt.value, group: flatList.groups[i] });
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
        openList(e.key === 'Home' ? 'first' : 'last');
      } else if (printable && searchable) {
        // Typing on a searchable select opens it with the search started.
        e.preventDefault();
        openList(undefined, e.key);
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

  /** PageUp/PageDown in the search box: about one visible page of options
   *  up or down, stopping at the ends. */
  function movePage(dir: 1 | -1) {
    if (flat.length === 0) return;
    const step = Math.max(1, Math.floor(viewH / OPTION_EST) - 1);
    const from = active < 0 ? (dir > 0 ? -1 : flat.length) : active;
    const target = Math.min(Math.max(from + dir * step, 0), flat.length - 1);
    const i = enabledIndex(target, dir) >= 0 ? enabledIndex(target, dir) : enabledIndex(target, dir > 0 ? -1 : 1);
    if (i >= 0) setActive(i);
  }

  /** Keys in the search box: arrows move through the matches, Enter picks,
   *  Escape closes; everything else edits the search text. */
  function onSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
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
      case 'PageUp':
      case 'PageDown':
        e.preventDefault();
        movePage(e.key === 'PageDown' ? 1 : -1);
        break;
      case 'Enter':
        e.preventDefault();
        choose(active);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        // Back on the trigger first, so Tab continues from the field.
        close(true);
        break;
    }
  }

  // Position the popup under (or above) the trigger, width-matched and kept
  // inside the screen. Mutates the list's style directly: it runs on every
  // scroll/resize and must not re-render the page.
  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const list = popupRef.current;
    if (!trigger || !list) return;
    const maxHeight = searchable ? MAX_SEARCH_POPUP_HEIGHT : MAX_LIST_HEIGHT;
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
    const natural = Math.min(list.scrollHeight, maxHeight);
    const below = vh - r.bottom - EDGE - 4;
    const above = r.top - EDGE - 4;
    const up = below < natural && above > below;
    const maxH = Math.max(Math.min(maxHeight, up ? above : below), searchable ? 160 : 96);
    list.style.maxHeight = `${maxH}px`;
    const height = Math.min(natural, maxH);
    list.style.top = `${up ? r.top - 4 - height : r.bottom + 4}px`;
    list.style.left = `${Math.min(Math.max(r.left, EDGE), vw - EDGE - width)}px`;
  }, [searchable]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place, flat.length, layout]);

  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if (popupRef.current && e.target instanceof Node && popupRef.current.contains(e.target)) return;
      place();
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || popupRef.current?.contains(t)) return;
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

  // Keep the active option in view while moving with the keyboard (and on a
  // new search). Only when the active option or the rows change, never when
  // a measurement lands, so it doesn't fight the user's own scrolling.
  useEffect(() => {
    if (!open || active < 0) return;
    if (!searchable) {
      document.getElementById(`${reactId}-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const list = listRef.current;
    const { offs, rowOf } = layoutRef.current;
    const r = rowOf.get(active);
    if (!list || r === undefined) return;
    const PAD = 4; // the list's p-1
    // Show the group heading too when the option is its group's first.
    const top = (r > 0 && rows[r - 1].kind === 'header' ? offs[r - 1] : offs[r]) + PAD;
    const bottom = offs[r + 1] + PAD;
    if (top < list.scrollTop) list.scrollTop = top - PAD;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom + PAD - list.clientHeight;
  }, [open, active, reactId, searchable, rows]);

  const renderOption = (o: SelectOption, i: number, vkey?: string) => {
    const isSelected = i === selectedIndex;
    return (
      <li
        key={`${i}-${o.value}`}
        ref={vkey ? observeRow : undefined}
        data-vkey={vkey}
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
      aria-activedescendant={open && active >= 0 && !searchable ? optionId(active) : undefined}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-required={required || undefined}
      aria-invalid={ariaInvalid || undefined}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      onClick={() => (open ? close(true) : openList())}
      onKeyDown={onKeyDown}
      className={`flex min-w-0 items-center gap-2 ${variant === 'bold' ? 'rounded-xl border-2' : 'rounded-sm border'} bg-surface text-left text-text-900 outline-none transition-[border-color,box-shadow] duration-[140ms] ease-out focus-visible:shadow-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-60 ${
        open
          ? 'border-primary'
          : ariaInvalid
            ? 'border-error focus-visible:shadow-[var(--ring-error)]'
            : 'border-border hover:border-text-400 focus:border-primary'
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

  const listbox = (
    <ul
      ref={(el) => {
        listRef.current = el;
        if (!searchable) popupRef.current = el;
        else if (el && ro) {
          ro.observe(el);
          return () => ro.unobserve(el);
        }
      }}
      data-vlist={searchable ? '' : undefined}
      onScroll={searchable ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
      id={listId}
      role="listbox"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : labelledBy}
      tabIndex={-1}
      style={searchable ? undefined : { position: 'fixed', top: 0, left: 0 }}
      className={`scrollbar-thin overflow-y-auto overscroll-contain p-1 ${
        searchable ? 'min-h-0 flex-1' : 'z-[70] rounded-sm border border-border bg-surface shadow-float'
      }`}
    >
      {searchable ? (
        <>
          <li role="presentation" aria-hidden style={{ height: layout.offs[firstRow] }} />
          {rows.slice(firstRow, endRow).map((r) =>
            r.kind === 'header' ? (
              <li key={r.key} ref={observeRow} data-vkey={r.key} role="presentation">
                <p className="px-3 pb-1 pt-2 text-caption font-bold uppercase tracking-wide text-text-400">{r.label}</p>
              </li>
            ) : (
              renderOption(r.option, r.index, r.key)
            ),
          )}
          <li role="presentation" aria-hidden style={{ height: layout.offs[rows.length] - layout.offs[endRow] }} />
        </>
      ) : visible.map((o, gi) =>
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
    </ul>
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
            value={selectedInAll >= 0 ? value : ''}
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
          searchable ? (
            <div
              ref={(el) => {
                popupRef.current = el;
              }}
              style={{ position: 'fixed', top: 0, left: 0 }}
              className="z-[70] flex flex-col overflow-hidden rounded-sm border border-border bg-surface shadow-float"
            >
              <div className="relative shrink-0 border-b border-border-soft p-1.5">
                <Search size={16} aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-400" />
                <input
                  ref={searchRef}
                  type="text"
                  role="combobox"
                  aria-expanded
                  aria-controls={listId}
                  aria-autocomplete="list"
                  aria-activedescendant={active >= 0 ? optionId(active) : undefined}
                  aria-label={searchPlaceholder}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={query}
                  onChange={(e) => changeQuery(e.target.value)}
                  onFocus={onOpen}
                  onKeyDown={onSearchKeyDown}
                  placeholder={searchPlaceholder}
                  className="h-10 w-full rounded-[8px] bg-surface-alt pl-9 pr-3 text-body-sm text-text-900 outline-none placeholder:text-text-400 focus-visible:shadow-[var(--ring)]"
                />
              </div>
              {listbox}
              {/* Hidden while a sticky entry («Digər») is the search's pick. */}
              {filtered && (filtered.truncated || (filtered.matches === 0 && !(query.trim() && flat[active]?.sticky))) && (
                <p className="shrink-0 border-t border-border-soft px-3 py-2 text-caption text-text-500" aria-live="polite">
                  {filtered.matches === 0
                    ? 'Heç nə tapılmadı.'
                    : `Cəmi ${filtered.matches} nəticə · ilk ${searchLimit} göstərilir`}
                </p>
              )}
            </div>
          ) : (
            listbox
          ),
          document.body,
        )}
    </>
  );
}
