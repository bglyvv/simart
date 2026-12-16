import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useAppStore, useActiveChild } from '../../store/useAppStore';
import { useUiStore } from '../../store/useUiStore';
import { useGuideStore, type GuideTourId } from '../../store/useGuideStore';
import {
  fetchGuideState,
  readLocalGuide,
  saveGuideState,
  writeLocalGuide,
  type FamilyGuideState,
  type GuideStatus,
  type GuideSubject,
} from '../../lib/guideService';
import { trapTab, useEscapeToClose } from '../ui/useOverlay';
import { DUR, EASE_IN_OUT, EASE_OUT } from '../ui/motion';
import { TOURS, canAutoStart, decodePath, type GuideStep } from './tourData';
import RobotArt from './RobotArt';

/* The robot guide: a step-by-step tour across the family app's pages with a
 * spotlight. Mounted once in App.tsx (inside the router), so it survives the
 * route changes the tour itself makes. Everything outside the highlighted
 * part is dimmed and not clickable; the highlighted part isn't clickable
 * either, so the tour stays in control. */

type Rect = { x: number; y: number; w: number; h: number };

const MOBILE_QUERY = '(max-width: 767px)';
const PAD = 8; // space between the target and the cut-out edge
const GAP = 14; // space between the cut-out and the bubble
const EDGE = 12; // minimum space between the bubble and the screen edge
const MAX_GET_TRIES = 3; // the guide-state GET: first try plus two quiet retries
const TARGET_WAIT_MS = 1300; // then a missing target's step is shown centred
const LATE_TARGET_MS = 6000; // a target that turns up this late still gets the spotlight
const ROUTE_WAIT_MS = 1500; // the same when navigation was redirected elsewhere

function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const on = () => setMobile(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}

function useViewport(): { vw: number; vh: number } {
  const [size, setSize] = useState(() => ({ vw: window.innerWidth, vh: window.innerHeight }));
  useEffect(() => {
    const on = () => setSize({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return size;
}

/** The first visible element with this data-tour value (the sidebar and the
 *  mobile drawer can both render the same one). */
function findTarget(name: string): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(name)}"]`);
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

function targetName(step: GuideStep, mobile: boolean): string | null {
  if (mobile && step.mobileTarget !== undefined) return step.mobileTarget;
  return step.target;
}

function isPinned(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    const p = getComputedStyle(n).position;
    if (p === 'fixed' || p === 'sticky') return true;
  }
  return false;
}

function scrollParentOf(el: HTMLElement): HTMLElement {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight) return n;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

/** Scrolls so the target sits in the free part of the screen: below the
 *  sticky Topbar and, on phones, above the bottom sheet. Instant, because the
 *  page moves behind the dark overlay anyway and the cut-out then glides. */
function scrollIntoFreeArea(el: HTMLElement, reserveBottom: number) {
  if (isPinned(el)) return;
  const sp = scrollParentOf(el);
  const isDoc = sp === document.scrollingElement || sp === document.documentElement;
  const spTop = isDoc ? 0 : sp.getBoundingClientRect().top;
  const header = document.querySelector<HTMLElement>('[data-guide-topbar]');
  const regionTop = spTop + (header?.offsetHeight ?? 0) + 16;
  const regionBottom = window.innerHeight - reserveBottom;
  const regionH = Math.max(80, regionBottom - regionTop);
  const r = el.getBoundingClientRect();
  const delta = r.height <= regionH ? r.top - (regionTop + (regionH - r.height) / 2) : r.top - regionTop;
  if (Math.abs(delta) > 2) sp.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Where the bubble goes: the preferred side if it fits, then any side that
 *  fits, else the spot that covers the least of the target. */
function placeBubble(
  hole: Rect | null,
  size: { w: number; h: number },
  vw: number,
  vh: number,
  mobile: boolean,
  preferred?: GuideStep['placement'],
): { x: number; y: number } {
  const { w, h } = size;
  if (mobile) {
    const x = EDGE;
    const bottomY = vh - h - EDGE;
    if (!hole) return { x, y: bottomY };
    const topY = EDGE;
    const atBottom: Rect = { x, y: bottomY, w, h };
    const atTop: Rect = { x, y: topY, w, h };
    if (overlapArea(atBottom, hole) === 0) return { x, y: bottomY };
    if (overlapArea(atTop, hole) === 0) return { x, y: topY };
    return overlapArea(atTop, hole) < overlapArea(atBottom, hole) ? { x, y: topY } : { x, y: bottomY };
  }
  if (!hole) return { x: (vw - w) / 2, y: (vh - h) / 2 };

  const cx = hole.x + hole.w / 2;
  const cy = hole.y + hole.h / 2;
  const spots = {
    bottom: { x: clamp(cx - w / 2, EDGE, vw - w - EDGE), y: hole.y + hole.h + GAP },
    top: { x: clamp(cx - w / 2, EDGE, vw - w - EDGE), y: hole.y - GAP - h },
    right: { x: hole.x + hole.w + GAP, y: clamp(cy - h / 2, EDGE, vh - h - EDGE) },
    left: { x: hole.x - GAP - w, y: clamp(cy - h / 2, EDGE, vh - h - EDGE) },
  };
  const fits = (p: { x: number; y: number }) => p.x >= EDGE - 0.5 && p.y >= EDGE - 0.5 && p.x + w <= vw - EDGE + 0.5 && p.y + h <= vh - EDGE + 0.5;
  const order = [preferred, 'bottom', 'top', 'right', 'left'].filter(Boolean) as (keyof typeof spots)[];
  for (const side of order) if (fits(spots[side])) return spots[side];

  // Nothing fits (a very large target): keep inside the screen, cover the least.
  let best = { x: EDGE, y: EDGE };
  let bestArea = Infinity;
  for (const side of order) {
    const p = { x: clamp(spots[side].x, EDGE, vw - w - EDGE), y: clamp(spots[side].y, EDGE, vh - h - EDGE) };
    const area = overlapArea({ ...p, w, h }, hole);
    if (area < bestArea) {
      bestArea = area;
      best = p;
    }
  }
  return best;
}

function remoteEntry(
  remote: { state: FamilyGuideState | null } | null,
  tour: GuideTourId,
  childId: string | null,
) {
  if (!remote?.state) return null;
  return tour === 'parent' ? remote.state.parent : remote.state.children.find((c) => c.childId === childId) ?? null;
}

export default function GuideTour() {
  const location = useLocation();
  const navigate = useNavigate();
  const path = decodePath(location.pathname);
  const parent = useAppStore((s) => s.parent);
  const child = useActiveChild();
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const multiChild = useAppStore((s) => s.children.length > 1);
  const { tour, index, direction, start, goTo, stop } = useGuideStore();
  const mobile = useIsMobile();
  const { vw, vh } = useViewport();
  const reduceMotion = useReducedMotion();

  const mode: GuideTourId = authedAsParent ? 'parent' : 'child';
  const familyId = parent?.familyId || null;
  const token = parent?.token || null;
  const backendFamily = !!(familyId && token);
  const subjectKey = !parent || !child ? null : mode === 'parent' ? `parent:${familyId ?? 'local'}` : `child:${child.childId ?? child.localId}`;
  const usesBackend = backendFamily && (mode === 'parent' || !!child?.childId);

  // ---- "already seen" state ----
  // A failed GET is retried quietly (backoff 3 s, 6 s; 3 tries in all). While
  // the state is unknown the tour never auto-starts.
  const [remote, setRemote] = useState<{
    familyId: string;
    state: FamilyGuideState | null;
    failed: boolean;
    attempts: number;
  } | null>(null);
  const attempts = remote?.familyId === familyId ? remote.attempts : 0;
  const needFetch =
    backendFamily && canAutoStart(mode, path) && (remote?.familyId !== familyId || (remote.failed && attempts < MAX_GET_TRIES));
  const fetchKey = needFetch ? `${familyId}:${attempts}` : null;
  useEffect(() => {
    if (!fetchKey || !familyId || !token) return;
    const tries = Number(fetchKey.split(':').pop());
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchGuideState(familyId, token)
        .then((state) => !cancelled && setRemote({ familyId, state, failed: false, attempts: tries + 1 }))
        .catch((err) => {
          // Don't auto-start on a backend error: nobody gets trapped by it.
          console.error('Bələdçi vəziyyəti yüklənmədi:', err);
          if (!cancelled) setRemote({ familyId, state: null, failed: true, attempts: tries + 1 });
        });
    }, tries * 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fetchKey, familyId, token]);

  // Re-send any PUT that failed earlier, once the server answers again.
  const kids = useAppStore((s) => s.children);
  const syncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!remote || remote.failed || !remote.state || remote.familyId !== familyId || !token) return;
    if (syncedFor.current === familyId) return;
    syncedFor.current = familyId;
    const subjects: { key: string; who: GuideSubject }[] = [
      { key: `parent:${familyId}`, who: { subject: 'parent' } },
      ...kids
        .filter((k) => k.childId)
        .map((k) => ({ key: `child:${k.childId}`, who: { subject: 'child', childId: k.childId! } as GuideSubject })),
    ];
    for (const { key, who } of subjects) {
      const entry = readLocalGuide(key);
      if (!entry?.pending) continue;
      saveGuideState(familyId, token, who, entry.version, entry.status)
        .then(() => writeLocalGuide(key, { ...entry, pending: false }))
        .catch((err) => console.error('Bələdçi vəziyyəti saxlanmadı:', err));
    }
  }, [remote, familyId, token, kids]);

  /** The stored version for whoever is using the app now; undefined = unknown. */
  const storedVersion = useMemo((): number | undefined => {
    if (!subjectKey) return undefined;
    const local = readLocalGuide(subjectKey)?.version ?? 0;
    if (!usesBackend) return local;
    if (!remote || remote.familyId !== familyId || remote.failed || !remote.state) return undefined;
    const entry =
      mode === 'parent' ? remote.state.parent : remote.state.children.find((c) => c.childId === child?.childId) ?? null;
    return Math.max(entry?.version ?? 0, local);
  }, [subjectKey, usesBackend, remote, familyId, mode, child?.childId]);

  // ---- auto-start ----
  const autoTried = useRef(new Set<string>());
  useEffect(() => {
    if (tour || !subjectKey || storedVersion === undefined) return;
    if (!canAutoStart(mode, path) || storedVersion >= TOURS[mode].version) return;
    if (autoTried.current.has(subjectKey)) return;
    // Give the page a moment, and never start over a PIN pad, a dialog or the menu.
    const timer = setInterval(() => {
      if (document.querySelector('[aria-modal="true"]') || useUiStore.getState().mobileMenuOpen) return;
      clearInterval(timer);
      autoTried.current.add(subjectKey);
      start(mode);
    }, 900);
    return () => clearInterval(timer);
  }, [tour, subjectKey, storedVersion, mode, path, start]);

  // ---- the running tour ----
  const backendChild = !!(familyId && child?.childId);
  const steps = useMemo(() => {
    if (!tour) return [];
    return TOURS[tour].steps.filter(
      (s) => !s.requires || (s.requires === 'multiChild' ? multiChild : backendChild),
    );
  }, [tour, multiChild, backendChild]);
  const step: GuideStep | undefined = steps[index];
  const active = !!tour && !!step;
  const stepKey = active ? `${tour}:${index}` : null;

  const childId = child?.childId ?? null;
  async function finish(status: GuideStatus) {
    const t = useGuideStore.getState().tour;
    stop();
    if (!t || !subjectKey || t !== mode) return;
    autoTried.current.add(subjectKey);
    const version = TOURS[t].version;
    // Replaying and skipping never downgrades an earlier "completed".
    const prev = [readLocalGuide(subjectKey), remoteEntry(remote, t, childId)];
    if (status === 'skipped' && prev.some((e) => e?.status === 'completed' && e.version >= version)) return;
    const entry = { version, status, updatedAt: new Date().toISOString() };
    if (usesBackend && familyId && token) {
      setRemote((r) => {
        if (!r || r.familyId !== familyId || !r.state) return r;
        const state = { ...r.state };
        if (t === 'parent') state.parent = entry;
        else state.children = [...state.children.filter((c) => c.childId !== childId), { ...entry, childId: childId ?? '' }];
        return { ...r, state };
      });
      try {
        await saveGuideState(
          familyId,
          token,
          t === 'parent' ? { subject: 'parent' } : { subject: 'child', childId: childId ?? '' },
          version,
          status,
        );
      } catch (err) {
        console.error('Bələdçi vəziyyəti saxlanmadı:', err);
        // Kept locally and re-sent after the next successful GET.
        writeLocalGuide(subjectKey, { ...entry, pending: true });
        syncedFor.current = null;
      }
    } else {
      writeLocalGuide(subjectKey, entry);
    }
  }

  // Stop (without saving) if the person changes.
  useEffect(() => {
    if (tour && (tour !== mode || !parent || !child)) stop();
  }, [tour, mode, parent, child, stop]);

  function next() {
    if (!active) return;
    if (index >= steps.length - 1) void finish('completed');
    else goTo(index + 1, 1);
  }
  function back() {
    if (active && index > 0) goTo(index - 1, -1);
  }
  function skip() {
    // Escape on the last step has seen everything: that's a finish.
    void finish(active && index >= steps.length - 1 ? 'completed' : 'skipped');
  }
  // Listeners and timers read the latest handlers through this ref.
  const actions = useRef({ next, back, skip, finish });
  useEffect(() => {
    actions.current = { next, back, skip, finish };
  });

  // ---- locate the step's target (navigating first when needed) ----
  const [located, setLocated] = useState<{ key: string; name: string | null; el: HTMLElement | null } | null>(null);
  const navigatedFor = useRef<string | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [bubbleSize, setBubbleSize] = useState<{ w: number; h: number } | null>(null);
  const sheetHeightRef = useRef(240);

  useEffect(() => {
    if (!step || !stepKey) return;
    const onRoute = path === step.route;
    if (!onRoute && navigatedFor.current !== stepKey) {
      navigatedFor.current = stepKey;
      // Replace, so the back button doesn't walk through every tour page.
      navigate(step.route, { replace: true });
    }
    const name = targetName(step, mobile);
    const startedAt = performance.now();
    let cancelled = false;
    let shownCentred = false;
    let timer: ReturnType<typeof setTimeout>;

    const resolve = (el: HTMLElement | null) => {
      if (cancelled) return;
      if (!el && name && step.skipIfMissing) {
        const to = index + direction;
        if (to >= steps.length) void actions.current.finish('completed');
        else if (to >= 0) {
          useGuideStore.getState().goTo(to, direction);
          return;
        }
      }
      if (el) scrollIntoFreeArea(el, mobile ? sheetHeightRef.current + EDGE * 2 : 16);
      setLocated({ key: stepKey, name, el });
    };
    const tick = () => {
      if (cancelled) return;
      const waited = performance.now() - startedAt;
      if (onRoute) {
        if (!name) return resolve(null);
        const el = findTarget(name);
        if (el) return resolve(el);
        if (waited > TARGET_WAIT_MS) {
          // Show the step centred now, but keep looking for a while: a slow
          // page (e.g. videos from the API) still gets its spotlight.
          if (step.skipIfMissing || waited > LATE_TARGET_MS) return resolve(null);
          if (!shownCentred) {
            shownCentred = true;
            setLocated({ key: stepKey, name, el: null });
          }
        }
      } else if (waited > ROUTE_WAIT_MS) {
        // Redirected elsewhere (e.g. a focus lock): show the step centred.
        return resolve(null);
      }
      timer = setTimeout(tick, 100);
    };
    timer = setTimeout(tick, onRoute ? 60 : 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [stepKey, step, path, mobile, navigate, index, direction, steps.length]);

  const ready = !!located && located.key === stepKey;

  // ---- follow the target on scroll, resize and layout changes ----
  const [rect, setRect] = useState<Rect | null>(null);
  useEffect(() => {
    if (!ready || !located?.el) return;
    let el: HTMLElement | null = located.el;
    let raf = 0;
    const loop = () => {
      if (!el?.isConnected) el = located.name ? findTarget(located.name) : null;
      const r = el?.getBoundingClientRect();
      const nextRect = r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      setRect((prev) =>
        prev && nextRect &&
        Math.abs(prev.x - nextRect.x) < 0.5 && Math.abs(prev.y - nextRect.y) < 0.5 &&
        Math.abs(prev.w - nextRect.w) < 0.5 && Math.abs(prev.h - nextRect.h) < 0.5
          ? prev
          : nextRect,
      );
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ready, located]);

  // The cut-out glides between steps, then follows scrolling exactly.
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const glide = ready && settledKey !== stepKey;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => setSettledKey(stepKey), 420);
    return () => clearTimeout(t);
  }, [ready, stepKey]);

  const liveRect = ready && located?.el ? rect : null;
  const hole: Rect | null = useMemo(() => {
    const rect = liveRect;
    if (!rect) return null;
    const x = clamp(rect.x - PAD, 6, vw - 6);
    const y = clamp(rect.y - PAD, 6, vh - 6);
    const right = clamp(rect.x + rect.w + PAD, 6, vw - 6);
    const bottom = clamp(rect.y + rect.h + PAD, 6, vh - 6);
    if (right - x < 4 || bottom - y < 4) return null;
    return { x, y, w: right - x, h: bottom - y };
  }, [liveRect, vw, vh]);

  // ---- bubble size and position ----
  useLayoutEffect(() => {
    const el = bubbleRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBubbleSize((prev) => (prev && prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }));
      if (mobile) sheetHeightRef.current = r.height;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, mobile]);

  const bubblePos = bubbleSize ? placeBubble(ready ? hole : null, bubbleSize, vw, vh, mobile, step?.placement) : null;

  // ---- page behind: inert while the tour runs; focus in the bubble ----
  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    // Wait a frame: the bubble mounts inside AnimatePresence in this commit.
    const raf = requestAnimationFrame(() => {
      if (root) root.inert = true;
      bubbleRef.current?.querySelector<HTMLElement>('[data-guide-primary]')?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      if (root) root.inert = false;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [active]);

  // Keep focus in the bubble when the focused button goes away (Keç on the
  // last step, Geri on the first).
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      const bubble = bubbleRef.current;
      if (bubble && !bubble.contains(document.activeElement)) {
        bubble.querySelector<HTMLElement>('[data-guide-primary]')?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [active, stepKey, ready]);

  useEscapeToClose(active, () => actions.current.skip());

  // → / ← / Enter (Escape = skip, via the overlay stack above).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        actions.current.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        actions.current.back();
      } else if (e.key === 'Enter' && !(t instanceof HTMLButtonElement)) {
        e.preventDefault();
        actions.current.next();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);

  const name = child?.name ?? '';
  const fill = (s: string) => s.replaceAll('{name}', name).replace(/,\s*!/, '!');
  const isLast = index === steps.length - 1;
  // While the next step is being located, the fading bubble keeps the text
  // of the step it is leaving instead of swapping it in place.
  const shownIndex =
    !ready && located && tour && located.key.startsWith(`${tour}:`) ? Number(located.key.split(':')[1]) : index;
  const shown = steps[shownIndex] ?? step;

  const holeTarget = ready && hole
    ? { x: hole.x, y: hole.y, width: hole.w, height: hole.h, backgroundColor: 'rgba(6, 8, 20, 0)' }
    : // Collapsed: parked just above the screen (a 0x0 box paints no shadow,
      // and one on screen would leave a faint seam).
      { x: vw / 2 - 12, y: -48, width: 24, height: 24, backgroundColor: 'rgba(6, 8, 20, 0.66)' };
  const holeTransition =
    reduceMotion || !glide ? { duration: 0 } : { duration: 0.36, ease: EASE_IN_OUT };

  return createPortal(
    <AnimatePresence>
      {active && step && (
        <motion.div
          key="guide"
          className="fixed inset-0 z-[80]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: DUR.exit } }}
          transition={{ duration: DUR.modal, ease: EASE_OUT }}
        >
          {/* Catches every click and tap on the page, the cut-out included. */}
          <div className="absolute inset-0" aria-hidden />

          {/* The dim layer with its rounded cut-out (a huge spread shadow). */}
          <motion.div
            aria-hidden
            className="pointer-events-none absolute left-0 top-0 rounded-2xl"
            style={{
              boxShadow: '0 0 0 200vmax rgba(6, 8, 20, 0.66)',
              outline: ready && hole ? '2px solid rgba(255, 255, 255, 0.85)' : 'none',
            }}
            initial={false}
            animate={holeTarget}
            transition={holeTransition}
          />

          <motion.div
            ref={bubbleRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="guide-title"
            aria-describedby="guide-text"
            onKeyDown={trapTab}
            tabIndex={-1}
            className={`absolute left-0 top-0 flex items-end gap-1 outline-none ${
              mobile ? '' : 'w-[min(420px,calc(100vw-24px))]'
            }`}
            style={mobile ? { width: vw - EDGE * 2 } : undefined}
            initial={false}
            animate={{
              x: bubblePos?.x ?? 0,
              y: bubblePos?.y ?? 0,
              opacity: ready && bubblePos ? 1 : 0,
              scale: ready || reduceMotion ? 1 : 0.97,
            }}
            transition={
              reduceMotion
                ? { duration: 0 }
                : {
                    x: { duration: glide ? 0.36 : 0, ease: EASE_IN_OUT },
                    y: { duration: glide ? 0.36 : 0, ease: EASE_IN_OUT },
                    opacity: { duration: DUR.pop, ease: EASE_OUT },
                    scale: { duration: DUR.pop, ease: EASE_OUT },
                  }
            }
          >
            <div className={`shrink-0 ${mobile ? 'hidden' : 'h-32 w-24'}`}>
              <RobotArt className="h-full w-full" />
            </div>
            <div className="relative min-w-0 flex-1 rounded-2xl border border-border bg-surface p-4 text-text-900 shadow-float">
              <div className="flex items-start gap-3">
                {mobile && (
                  <div className="-mb-1 -mt-2 h-20 w-16 shrink-0">
                    <RobotArt className="h-full w-full" />
                  </div>
                )}
                <div className="min-w-0 flex-1" aria-live="polite" aria-atomic="true">
                  <p className="text-caption font-semibold tabular-nums text-text-500">
                    {shownIndex + 1} / {steps.length}
                  </p>
                  <h2 id="guide-title" className="mt-0.5 font-display text-h4 font-semibold text-text-900">
                    {fill(shown.title)}
                  </h2>
                  <p id="guide-text" className="mt-1 text-body-sm text-text-700">
                    {fill(shown.text)}
                  </p>
                </div>
              </div>
              <div className="mt-4 flex items-center gap-2">
                {!isLast && (
                  <button
                    type="button"
                    onClick={skip}
                    className="press focus-ring -ml-2 h-11 rounded-sm px-3 text-body-sm font-semibold text-text-500 hover:bg-surface-alt hover:text-text-700"
                  >
                    Keç
                  </button>
                )}
                <div className="ml-auto flex items-center gap-2">
                  {index > 0 && (
                    <button
                      type="button"
                      onClick={back}
                      aria-label="Geri"
                      className="press focus-ring flex h-11 items-center gap-1.5 rounded-sm border border-border px-3 text-body-sm font-semibold text-text-700 hover:bg-surface-alt"
                    >
                      <ArrowLeft size={15} aria-hidden />
                      <span className="hidden min-[400px]:inline">Geri</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-guide-primary
                    onClick={next}
                    className="press focus-ring flex h-11 items-center gap-1.5 rounded-sm bg-primary px-4 text-body-sm font-semibold text-white shadow-soft hover:brightness-95"
                  >
                    {isLast ? (
                      <>
                        Bitir <Check size={15} aria-hidden />
                      </>
                    ) : (
                      <>
                        Növbəti <ArrowRight size={15} aria-hidden />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
