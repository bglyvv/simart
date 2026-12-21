import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useAppStore, useActiveChild, useFamilySession, getFamilySession, type FamilySession } from '../../store/useAppStore';
import { fetchMe } from '../../lib/identityService';
import { useUiStore } from '../../store/useUiStore';
import { useGuideStore, type GuideTourId } from '../../store/useGuideStore';
import {
  GuideApiError,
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
import { TOURS, canAutoStart, decodePath, stepPose, type GuideStep } from './tourData';
import RobotArt from './RobotArt';
import RobotActor, { ACTOR_H, ACTOR_W } from './RobotActor';
import { SIDED_POSES, preloadRobotPoses, type RobotPose } from './robotPoses';

/* The robot guide: a step-by-step tour across the family app's pages with a
 * spotlight. Mounted once in App.tsx (inside the router), so it survives the
 * route changes the tour itself makes. Everything outside the highlighted
 * part is dimmed and not clickable; the highlighted part isn't clickable
 * either, so the tour stays in control.
 *
 * On desktop the robot (RobotActor) is its own character in the overlay: it
 * walks from one step's spot to the next, and before a step on another page
 * it walks to that page's sidebar link (spotlit), points at it, and only then
 * does the page change; on the new page it walks on from there. The bubble
 * appears as the robot lands. On phones the robot stays inside the sheet. */

type Rect = { x: number; y: number; w: number; h: number };

const MOBILE_QUERY = '(max-width: 767px)';
const PAD = 8; // space between the target and the cut-out edge
const GAP = 14; // space between the cut-out and the bubble
const EDGE = 12; // minimum space between the bubble and the screen edge
const MAX_GET_TRIES = 3; // the guide-state GET: first try plus two quiet retries
const TARGET_WAIT_MS = 1300; // then a missing target's step is shown centred
const LATE_TARGET_MS = 6000; // a target that turns up this late still gets the spotlight
const ROUTE_WAIT_MS = 1500; // the same when navigation was redirected elsewhere
// The robot's box. Desktop: RobotActor's ACTOR_W × ACTOR_H, standing beside
// the bubble; phone: inside it (h-20 w-16, after its 1px border and 16px padding).
const ROBOT_GAP = 4; // between the robot's box and the bubble
const ROBOT_SHOULDER = 48; // px from the top of the robot's box to its pointing arm
const TRANSIT_PAUSE_MS = 380; // the robot points at the menu link this long
const TRANSIT_MAX_MS = 2400; // the page changes by then even if the robot is late
const ROBOT_INSET_MOBILE = 1 + 16;
const ROBOT_W_MOBILE = 64;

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
 *  sticky Topbar and, on phones, above the bottom sheet. Smooth on desktop,
 *  while the robot walks there (the cut-out and the robot follow the target);
 *  instant on phones and under reduced motion. */
function scrollIntoFreeArea(el: HTMLElement, reserveBottom: number, smooth: boolean) {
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
  if (Math.abs(delta) > 2) sp.scrollBy({ top: delta, behavior: (smooth ? 'smooth' : 'instant') as ScrollBehavior });
}

/** The visible sidebar link to this route (the robot walks there before the
 *  page changes), or null. */
function findNavLink(route: string): Rect | null {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('aside a[href], nav a[href]')) {
    let p: string;
    try {
      p = decodePath(new URL(a.href).pathname);
    } catch {
      continue;
    }
    if (p !== route) continue;
    const r = a.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight) {
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    }
  }
  return null;
}

const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b ||
  (!!a && !!b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5);

function padRect(r: Rect, vw: number, vh: number): Rect | null {
  const x = clamp(r.x - PAD, 6, vw - 6);
  const y = clamp(r.y - PAD, 6, vh - 6);
  const right = clamp(r.x + r.w + PAD, 6, vw - 6);
  const bottom = clamp(r.y + r.h + PAD, 6, vh - 6);
  if (right - x < 4 || bottom - y < 4) return null;
  return { x, y, w: right - x, h: bottom - y };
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

/** A guide call answered 403 or 404: the account may have moved to another
 *  family (a link made on this or another device moves a child into the
 *  parent's family, or a lone parent into the child's), so the familyId (and
 *  a parent's token) on this device is stale. The moved child gets 403; the
 *  moved parent's old token names its retired family, which gets 404.
 *  Re-reads `/me` into the store and returns the new session when the family
 *  changed, else null. */
async function sessionAfterMove(err: unknown, familyId: string, token: string): Promise<FamilySession | null> {
  if (!(err instanceof GuideApiError) || (err.status !== 403 && err.status !== 404)) return null;
  try {
    useAppStore.getState().applyMe(await fetchMe(token));
  } catch {
    return null;
  }
  const next = getFamilySession();
  return next?.familyId && next.token && next.familyId !== familyId ? next : null;
}

export default function GuideTour() {
  const location = useLocation();
  const navigate = useNavigate();
  const path = decodePath(location.pathname);
  const session = useFamilySession();
  const child = useActiveChild();
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const multiChild = useAppStore((s) => s.children.length > 1);
  const { tour, index, direction, start, goTo, stop } = useGuideStore();
  const mobile = useIsMobile();
  const { vw, vh } = useViewport();
  const reduceMotion = useReducedMotion();

  const mode: GuideTourId = authedAsParent ? 'parent' : 'child';
  const familyId = session?.familyId || null;
  const token = session?.token || null;
  const backendFamily = !!(familyId && token);
  const subjectKey = !session || !child ? null : mode === 'parent' ? `parent:${familyId ?? 'local'}` : `child:${child.childId ?? child.localId}`;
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
        .catch(async (err) => {
          // The family moved under us: the store now has the new familyId,
          // which starts a fresh read of the new family's state.
          if (await sessionAfterMove(err, familyId, token)) return;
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
      // A child account may only write its own entry.
      ...(session?.kind === 'parent' ? [{ key: `parent:${familyId}`, who: { subject: 'parent' } as GuideSubject }] : []),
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
  }, [remote, familyId, token, kids, session?.kind]);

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
  // An unlinked child account sees "add a parent" in place of the feed.
  const socialLocked = useAppStore((s) => !!s.childAccount && !s.childAccount.linked);
  const steps = useMemo(() => {
    if (!tour) return [];
    return TOURS[tour].steps.filter(
      (s) =>
        !s.requires ||
        (s.requires === 'multiChild' ? multiChild : s.requires === 'socialOpen' ? !socialLocked : backendChild),
    );
  }, [tour, multiChild, backendChild, socialLocked]);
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
      const who: GuideSubject = t === 'parent' ? { subject: 'parent' } : { subject: 'child', childId: childId ?? '' };
      try {
        try {
          await saveGuideState(familyId, token, who, version, status);
        } catch (err) {
          // Moved to another family: save there instead (the row moved too).
          const moved = await sessionAfterMove(err, familyId, token);
          if (!moved) throw err;
          await saveGuideState(moved.familyId, moved.token, who, version, status);
        }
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
    if (tour && (tour !== mode || !session || !child)) stop();
  }, [tour, mode, session, child, stop]);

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

  // ---- the robot's trip to another page's menu link (desktop) ----
  // Before a step on another page, the robot walks to that page's sidebar
  // link (or off the left edge when there is none), points at it, and then
  // the page changes. `arrivedKey` is the last step the robot has reached.
  const [transit, setTransit] = useState<{
    key: string;
    route: string;
    rect: Rect | null;
    arrived: boolean;
    navigated: boolean;
  } | null>(null);
  const [arrivedKey, setArrivedKey] = useState<string | null>(null);
  const robotPlaced = arrivedKey !== null;
  const useTransit = !mobile && !reduceMotion && robotPlaced;

  // ---- locate the step's target (navigating first when needed) ----
  const [located, setLocated] = useState<{ key: string; name: string | null; el: HTMLElement | null } | null>(null);
  const navigatedFor = useRef<string | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [bubbleSize, setBubbleSize] = useState<{ w: number; h: number } | null>(null);
  const sheetHeightRef = useRef(240);

  /** Changes the page for this step (once). */
  const navigateFor = useRef((key: string, route: string) => {
    if (navigatedFor.current === key) return;
    navigatedFor.current = key;
    // Replace, so the back button doesn't walk through every tour page.
    navigate(route, { replace: true });
  });
  useEffect(() => {
    navigateFor.current = (key: string, route: string) => {
      if (navigatedFor.current === key) return;
      navigatedFor.current = key;
      navigate(route, { replace: true });
    };
  }, [navigate]);

  const transitKey = transit?.key ?? null;
  const transitNavigated = !!transit?.navigated;
  useEffect(() => {
    if (!step || !stepKey) return;
    const onRoute = path === step.route;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    if (!onRoute && navigatedFor.current !== stepKey) {
      if (!useTransit) {
        navigateFor.current(stepKey, step.route);
      } else {
        // Let the robot walk to the menu link first (see the transit effect).
        if (transitKey !== stepKey) {
          const route = step.route;
          timer = setTimeout(() => setTransit({ key: stepKey, route, rect: findNavLink(route), arrived: false, navigated: false }), 0);
        }
        return () => clearTimeout(timer);
      }
    }
    const name = targetName(step, mobile);
    const startedAt = performance.now();
    let shownCentred = false;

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
      if (el) scrollIntoFreeArea(el, mobile ? sheetHeightRef.current + EDGE * 2 : 16, !mobile && !reduceMotion);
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
  }, [stepKey, step, path, mobile, index, direction, steps.length, useTransit, transitKey, transitNavigated, reduceMotion]);

  // The page changes once the robot has pointed at the link for a moment, or
  // after TRANSIT_MAX_MS whatever happens (a slow frame, a hidden tab).
  useEffect(() => {
    if (!transit || transit.navigated || transit.key !== stepKey) return;
    const go = () => {
      navigateFor.current(transit.key, transit.route);
      setTransit((t) => (t && t.key === transit.key ? { ...t, navigated: true } : t));
    };
    const timer = setTimeout(go, transit.arrived ? TRANSIT_PAUSE_MS : TRANSIT_MAX_MS);
    return () => clearTimeout(timer);
  }, [transit, stepKey]);

  const found = !!located && located.key === stepKey;

  // ---- follow the target on scroll, resize and layout changes ----
  // Tagged with its step, so a rect left over from the previous step is
  // never used for this one.
  const [measured, setMeasured] = useState<{ key: string; rect: Rect | null } | null>(null);
  useEffect(() => {
    if (!found || !located?.el) return;
    const key = located.key;
    let el: HTMLElement | null = located.el;
    let raf = 0;
    const loop = () => {
      if (!el?.isConnected) el = located.name ? findTarget(located.name) : null;
      const r = el?.getBoundingClientRect();
      const nextRect = r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      setMeasured((prev) => (prev && prev.key === key && sameRect(prev.rect, nextRect) ? prev : { key, rect: nextRect }));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [found, located]);

  // Ready = found, and (with a target) measured.
  const ready = found && (!located?.el || measured?.key === stepKey);
  const liveRect = ready && located?.el ? measured!.rect : null;
  const hole: Rect | null = useMemo(() => (liveRect ? padRect(liveRect, vw, vh) : null), [liveRect, vw, vh]);

  // ---- the cut-out shown right now ----
  // Ready: the step's target. Walking to another page: that page's menu link.
  // Otherwise (the next step is being found) it holds where it was while the
  // page is still the one it was on, instead of collapsing for a moment.
  const transitActive = !!transit && transit.key === stepKey && !ready;
  const transitHole = transitActive && transit.rect ? padRect(transit.rect, vw, vh) : null;
  const [held, setHeld] = useState<{ rect: Rect | null; route: string } | null>(null);
  if (ready && step && (!held || held.route !== step.route || !sameRect(held.rect, hole))) {
    setHeld({ rect: hole, route: step.route });
  }
  const heldHole = held && held.route === path ? held.rect : null;
  const shownHole = ready ? hole : transitHole ?? heldHole;

  // It glides when it moves to a new thing, then follows scrolling exactly.
  const holeMode = ready ? `s:${stepKey}` : transitHole ? `t:${stepKey}` : 'hold';
  const [settledMode, setSettledMode] = useState<string | null>(null);
  const glide = holeMode !== 'hold' && settledMode !== holeMode;
  useEffect(() => {
    const t = setTimeout(() => setSettledMode(holeMode), 420);
    return () => clearTimeout(t);
  }, [holeMode]);

  // ---- bubble size and position ----
  useLayoutEffect(() => {
    const el = bubbleRef.current;
    if (!el) return;
    const measure = () => {
      // Layout size, not getBoundingClientRect: the pop-in's scale (0.97)
      // would shrink it, and ResizeObserver doesn't fire on a scale change.
      const r = { width: el.offsetWidth, height: el.offsetHeight };
      setBubbleSize((prev) => (prev && prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }));
      if (mobile) sheetHeightRef.current = r.height;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, mobile]);

  // Desktop: the bubble and the robot are placed as one block (robot, gap,
  // bubble; bottoms aligned), with the robot on the side nearer the target.
  const cardSize = bubbleSize;
  const placeHole = ready ? hole : null;
  const blockSize = cardSize
    ? mobile
      ? cardSize
      : { w: cardSize.w + ACTOR_W + ROBOT_GAP, h: Math.max(cardSize.h, ACTOR_H) }
    : null;
  const blockPos = blockSize ? placeBubble(placeHole, blockSize, vw, vh, mobile, step?.placement) : null;
  const robotRight =
    !mobile && !!blockPos && !!blockSize && !!placeHole && placeHole.x + placeHole.w / 2 > blockPos.x + blockSize.w / 2;
  const bubblePos =
    blockPos && blockSize && cardSize
      ? mobile
        ? blockPos
        : { x: blockPos.x + (robotRight ? 0 : ACTOR_W + ROBOT_GAP), y: blockPos.y + blockSize.h - cardSize.h }
      : null;
  const robotSpot =
    !mobile && blockPos && blockSize && cardSize
      ? { x: robotRight ? blockPos.x + cardSize.w + ROBOT_GAP : blockPos.x, y: blockPos.y + blockSize.h - ACTOR_H }
      : null;

  // The bubble shows once the step is found and (desktop) the robot is landing.
  const cardVisible = ready && !!bubblePos && (mobile || !!reduceMotion || arrivedKey === stepKey);
  // A safety net: never wait on the robot for long.
  useEffect(() => {
    if (!ready || mobile || !stepKey) return;
    const t = setTimeout(() => setArrivedKey(stepKey), 2200);
    return () => clearTimeout(t);
  }, [ready, mobile, stepKey]);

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
      // The next tour starts with the robot appearing in place.
      setArrivedKey(null);
      setTransit(null);
      setHeld(null);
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

  useEffect(() => {
    if (!active) return;
    preloadRobotPoses();
    // Start fetching three.js and the model while the first step is found.
    void import('./robot3d').catch(() => {});
  }, [active]);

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

  // ---- the robot's pose ----
  // Sided poses (point, explain, lean) reach to the right; mirror them when
  // the target's centre is left of the robot, so the arm faces the target.
  // While the next step is being located, keep the last side.
  const pose = shown ? stepPose(shown) : 'idle';
  const robotCx = mobile
    ? bubblePos
      ? bubblePos.x + ROBOT_INSET_MOBILE + ROBOT_W_MOBILE / 2
      : null
    : robotSpot
      ? robotSpot.x + ACTOR_W / 2
      : null;
  const flipNow = ready ? (hole && robotCx !== null ? hole.x + hole.w / 2 < robotCx : false) : null;
  const [lastFlip, setLastFlip] = useState(false);
  if (flipNow !== null && flipNow !== lastFlip) setLastFlip(flipNow);
  const flip = SIDED_POSES.has(pose) && (flipNow ?? lastFlip);

  // ---- where the desktop robot is heading ----
  let actorSpot: { x: number; y: number } | null = null;
  let actorLeg = stepKey ?? '';
  let actorPose: RobotPose = pose;
  let actorFlip = flip;
  if (!mobile && active) {
    if (transitActive && transit) {
      actorLeg = `t:${transit.key}`;
      if (transit.rect) {
        // Beside the link, the pointing arm level with it.
        actorSpot = {
          x: Math.min(transit.rect.x + transit.rect.w + 12, vw - ACTOR_W - EDGE),
          y: clamp(transit.rect.y + transit.rect.h / 2 - ROBOT_SHOULDER, EDGE, vh - ACTOR_H - EDGE),
        };
        actorPose = 'point';
        actorFlip = true;
      } else {
        // No link to show: off the left edge, and back in on the new page.
        actorSpot = { x: -ACTOR_W - 40, y: clamp(vh * 0.55 - ACTOR_H / 2, EDGE, vh - ACTOR_H - EDGE) };
        actorPose = 'idle';
        actorFlip = false;
      }
    } else if (ready && robotSpot) {
      actorSpot = robotSpot;
    }
  }
  const onRobotArrive = (leg: string) => {
    if (leg.startsWith('t:')) {
      const key = leg.slice(2);
      setTransit((t) => (t && t.key === key && !t.arrived ? { ...t, arrived: true } : t));
    } else {
      setArrivedKey(leg);
    }
  };

  const holeTarget = shownHole
    ? { x: shownHole.x, y: shownHole.y, width: shownHole.w, height: shownHole.h, backgroundColor: 'rgba(6, 8, 20, 0)' }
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
              outline: shownHole ? '2px solid rgba(255, 255, 255, 0.85)' : 'none',
            }}
            initial={false}
            animate={holeTarget}
            transition={holeTransition}
          />

          {!mobile && (
            <RobotActor
              spot={actorSpot}
              legKey={actorLeg}
              pose={actorPose}
              flip={actorFlip}
              reduceMotion={!!reduceMotion}
              onArrive={onRobotArrive}
            />
          )}

          <motion.div
            ref={bubbleRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="guide-title"
            aria-describedby="guide-text"
            onKeyDown={trapTab}
            tabIndex={-1}
            className={`absolute left-0 top-0 outline-none ${mobile ? '' : 'w-[min(324px,calc(100vw-140px))]'}`}
            style={mobile ? { width: vw - EDGE * 2 } : undefined}
            initial={false}
            animate={{
              x: bubblePos?.x ?? 0,
              y: bubblePos?.y ?? 0,
              opacity: cardVisible ? 1 : 0,
              scale: cardVisible || reduceMotion ? 1 : 0.97,
            }}
            transition={
              reduceMotion
                ? { duration: 0 }
                : {
                    // It moves only while hidden or to follow scrolling: no glide.
                    x: { duration: 0 },
                    y: { duration: 0 },
                    opacity: { duration: DUR.pop, ease: EASE_OUT },
                    scale: { duration: DUR.pop, ease: EASE_OUT },
                  }
            }
          >
            <div className="relative min-w-0 rounded-2xl border border-border bg-surface p-4 text-text-900 shadow-float">
              <div className="flex items-start gap-3">
                {mobile && (
                  <div className="-mb-1 -mt-2 h-20 w-16 shrink-0">
                    <RobotArt pose={pose} flip={flip} className="h-full w-full" />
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
