import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';

/** Shared behaviour for anything that sits on top of the page (Modal,
 *  MobileDrawer): Escape closes the top-most one only, the page behind
 *  doesn't scroll, focus moves in on open and goes back to the opener on
 *  close, and Tab stays inside. */

// ---- Escape: a stack, so only the top-most overlay closes ----
const escapeStack: { current: () => void }[] = [];

function onDocumentKeyDown(e: KeyboardEvent) {
  // A Select or another widget that handled Escape itself calls
  // preventDefault/stopPropagation; leave it alone then.
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.current();
}

export function useEscapeToClose(active: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  });

  useEffect(() => {
    if (!active) return;
    const entry = { current: () => latest.current() };
    escapeStack.push(entry);
    if (escapeStack.length === 1) document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      const i = escapeStack.indexOf(entry);
      if (i >= 0) escapeStack.splice(i, 1);
      if (escapeStack.length === 0) document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, [active]);
}

// ---- Scroll lock: counted, so two overlays don't fight over it ----
let lockCount = 0;
let savedOverflow = '';

export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    if (lockCount === 0) {
      savedOverflow = root.style.overflow;
      root.style.overflow = 'hidden';
    }
    lockCount += 1;
    return () => {
      lockCount -= 1;
      if (lockCount === 0) root.style.overflow = savedOverflow;
    };
  }, [active]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getClientRects().length > 0,
  );
}

/** Moves focus into `panel` when `active` turns on (to `pick(panel)`, or the
 *  panel itself), unless something inside already has it (an autoFocus
 *  field), and gives focus back to whatever had it before on close. */
export function useFocusOnOpen(
  active: boolean,
  panel: RefObject<HTMLElement | null>,
  pick?: (panel: HTMLElement) => HTMLElement | null | undefined,
) {
  const pickRef = useRef(pick);
  useEffect(() => {
    pickRef.current = pick;
  });

  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    // Wait a frame: the panel mounts inside AnimatePresence in this commit.
    const raf = requestAnimationFrame(() => {
      const el = panel.current;
      if (!el || el.contains(document.activeElement)) return;
      const target = pickRef.current?.(el) ?? el;
      target.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      if (opener && opener.isConnected && typeof opener.focus === 'function') {
        opener.focus({ preventScroll: true });
      }
    };
  }, [active, panel]);
}

/** onKeyDown for the panel: keeps Tab and Shift+Tab inside it. */
export function trapTab(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return;
  const items = focusableIn(e.currentTarget);
  if (items.length === 0) {
    e.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const current = document.activeElement;
  if (e.shiftKey && (current === first || current === e.currentTarget)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && current === last) {
    e.preventDefault();
    first.focus();
  }
}
