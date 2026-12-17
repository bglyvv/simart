import { useEffect, useRef, useState } from 'react';

/** Why the shield turned white. `blur`/`hidden`: the window lost focus or the
 *  tab/app was switched. `printscreen`: the PrintScreen key. `shortcut`: a
 *  known screenshot or print shortcut (Win/Cmd+Shift+…, Ctrl/Cmd+P). */
export type ShieldReason = 'blur' | 'hidden' | 'printscreen' | 'shortcut';

export interface ScreenshotShieldOptions {
  /** Called for every trigger (blur, hidden tab, PrintScreen, shortcut). The
   *  caller dedupes; several can arrive for one real exit. */
  onAway?: (reason: ShieldReason) => void;
  /** Called whenever the window is focused or the tab becomes visible again,
   *  and when the shield recovers (also after a key trigger). */
  onBack?: () => void;
}

/** After a keyboard trigger with no focus loss, the white page stays this long
 *  (or until the next tap/key), so a snipping tool opened by the shortcut
 *  captures only white. */
const KEY_HOLD_MS = 1500;

/** Html class while the shield is active: no text selection, white print
 *  (see the "Screenshot shield" section in index.css). */
const ACTIVE_CLASS = 'shield-active';

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');

const focused = () => !document.hidden && document.hasFocus();

function wipeClipboard() {
  try {
    void navigator.clipboard?.writeText('').catch(() => {});
  } catch {
    /* no clipboard access: nothing to do */
  }
}

/** A web page can't block screenshots: phone screenshots and most OS
 *  shortcuts never reach it. What it can do, while `active`:
 *  - turn the screen white the instant it loses focus, its tab/app is hidden,
 *    or a screenshot/print key reaches it (returned as `shielded`);
 *  - wipe the clipboard after PrintScreen (best effort);
 *  - block Ctrl/Cmd+P, text selection, copy/cut and the context menu outside
 *    answer fields; print as a white page.
 *
 *  Recovery: after a blur/hidden trigger the shield stays until the window is
 *  visible and focused again (`focus`/`visibilitychange`, or the next tap when
 *  a phone returns without a focus event). After a keyboard trigger with focus
 *  still here, it clears on the next tap or key, or after 1.5 s if the window
 *  still has focus (otherwise it waits for focus as above). */
export function useScreenshotShield(active: boolean, options: ScreenshotShieldOptions = {}): boolean {
  const [shielded, setShielded] = useState(false);
  const optsRef = useRef(options);
  useEffect(() => {
    optsRef.current = options;
  });

  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    root.classList.add(ACTIVE_CLASS);

    let mode: 'none' | 'away' | 'key' = 'none';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const recover = () => {
      clearTimer();
      mode = 'none';
      setShielded(false);
      // Also after a key trigger with no focus loss, so the caller's away
      // state resets the same way as on a focus event.
      optsRef.current.onBack?.();
    };
    const shieldAway = (reason: ShieldReason) => {
      clearTimer();
      mode = 'away';
      setShielded(true);
      optsRef.current.onAway?.(reason);
    };
    const shieldKey = (reason: ShieldReason) => {
      clearTimer();
      if (mode !== 'away') mode = 'key';
      setShielded(true);
      optsRef.current.onAway?.(reason);
      timer = setTimeout(() => {
        timer = undefined;
        if (mode !== 'key') return;
        if (focused()) recover();
        else mode = 'away'; // focus left meanwhile: wait for it to come back
      }, KEY_HOLD_MS);
    };

    const isTrigger = (e: KeyboardEvent): ShieldReason | null => {
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') return 'printscreen';
      const k = e.key.toLowerCase();
      // Win+Shift+S (arrives as Meta+Shift on some setups), Cmd+Shift+3/4/5 and
      // Cmd+Ctrl+Shift+… on a Mac. Shield as soon as Meta+Shift are both held:
      // the OS usually swallows the last key before the page sees it.
      if (e.metaKey && e.shiftKey) return 'shortcut';
      if ((e.ctrlKey || e.metaKey) && k === 'p') return 'shortcut';
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const reason = isTrigger(e);
      if (reason) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') e.preventDefault();
        if (reason === 'printscreen') wipeClipboard();
        if (!e.repeat) shieldKey(reason);
        return;
      }
      if (mode === 'key' && !['Shift', 'Meta', 'Control', 'Alt', 'OS'].includes(e.key)) recover();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Windows often sends PrintScreen only as keyup, after the OS copied it.
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        wipeClipboard();
        shieldKey('printscreen');
      }
    };
    const onPointerDown = () => {
      if (mode === 'key' || (mode === 'away' && focused())) recover();
    };
    const onBlur = () => shieldAway('blur');
    const onFocus = () => {
      if (mode === 'away' && focused()) recover();
      optsRef.current.onBack?.();
    };
    const onVisibility = () => {
      if (document.hidden) {
        shieldAway('hidden');
        return;
      }
      if (mode === 'away' && focused()) recover();
      optsRef.current.onBack?.();
    };
    const onCopy = (e: ClipboardEvent) => {
      if (!isEditable(e.target)) e.preventDefault();
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!isEditable(e.target)) e.preventDefault();
    };

    // Capture phase so the page's own handlers (and a focused modal) can't
    // swallow a trigger first.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('contextmenu', onContextMenu);
    return () => {
      clearTimer();
      root.classList.remove(ACTIVE_CLASS);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('contextmenu', onContextMenu);
      setShielded(false);
    };
  }, [active]);

  return active && shielded;
}
