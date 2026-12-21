import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, Settings as SettingsIcon, Plus, Sparkles, Clock, X, HelpCircle, Minus, Hourglass } from 'lucide-react';
import { toast } from 'sonner';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar, { AvatarButton, XpPill, IconButton, NotificationBell } from '../components/Topbar';
import Card from '../components/ui/Card';
import ProgressBar from '../components/ui/ProgressBar';
import IconTile from '../components/ui/IconTile';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Input from '../components/ui/Input';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import EmptyState from '../components/ui/EmptyState';
import { initialsOf } from '../components/ui/initials';
import { isOffline } from '../lib/net';
import XpBurst, { type XpBurstItem } from '../components/ui/XpBurst';
import { Icon } from '../lib/icons';
import ThemeArt from '../components/illustrations/ThemeArt';
import type { ThemeArtName } from '../components/illustrations/themeArtAssets';
import { useIsIllustratedTheme } from '../lib/useActiveTheme';
import { useAppStore, useActiveChild, LEAGUE_TIERS, EMPTY_RECORD, useFamilySession } from '../store/useAppStore';
import { useActivityStore } from '../store/useActivityStore';
import { celebrate } from '../lib/confetti';
import { todayIso } from '../lib/dob';
import { fetchScreenTime } from '../lib/focusService';
import {
  fetchHabitCategories,
  fetchHabitCompletions,
  fetchHabitStreak,
  completeHabitTask,
  uncompleteHabitTask,
  createFamilyHabitTask,
  MAX_FAMILY_TASKS,
  MAX_TASK_XP,
  type HabitCategory as BackendHabitCategory,
  type HabitStreak,
  type HabitQuestion,
  type HabitAnswer,
  type HabitCompletionResult,
  type HabitAnimIcon,
  isWrongHabitAnswers,
  fetchHabitProgress,
  stepHabitProgress,
} from '../lib/habitsService';
import HabitQuestionsDialog from '../components/habits/HabitQuestionsDialog';
import HabitProgressIcon, { HabitFillIcon } from '../components/habits/HabitProgressIcon';
import { TINT_TEXT } from '../components/ui/colors';
import habitsData from '../data/habits.json';
import { useNavigate } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';

/** What a row shows: parts done today and whether it's complete. */
interface RowView {
  count: number;
  done: boolean;
}

/** A row's state as the server last confirmed it, with the XP it paid. */
interface Confirmed extends RowView {
  xp: number;
}

/** One save waiting in a row's queue. `optimistic` ops were already shown on
 *  screen at the tap; the dialog's answered completion isn't, and its
 *  `waiter` tells the dialog how it went. */
type SyncOp = {
  optimistic: boolean;
  answers?: HabitAnswer[];
  sent?: boolean;
  waiter?: { resolve: () => void; reject: (err: unknown) => void };
} & (
  | { kind: 'step'; dir: 1 | -1; completes?: boolean }
  | { kind: 'complete' }
  | { kind: 'uncomplete' }
);

/** A row's saves: waiting ones, how many are on their way, and whether a
 *  barrier one is (nothing else may start then). */
interface RowSync {
  queue: SyncOp[];
  inFlight: number;
  barrierInFlight: boolean;
  /** More than one request ran at once since the row was last settled. */
  parallel: boolean;
  /** A request failed since the row was last settled (one toast). */
  failed: boolean;
}

/** Part steps run side by side; anything that completes or un-completes
 *  waits for the row's earlier requests, and later taps wait for it. */
function isBarrier(op: SyncOp): boolean {
  return op.kind !== 'step' || !!op.completes || !!op.waiter;
}

/** sessionStorage key for saves still on their way when the page went away. */
const PENDING_KEY = 'simart-habit-pending';

function readPendingSnapshot(
  childId: string,
  date: string,
): { rows: string[]; expected: Record<string, number> } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as {
      childId: string;
      date: string;
      at: number;
      rows: string[];
      expected: Record<string, number>;
    };
    if (snap.childId !== childId || snap.date !== date || Date.now() - snap.at > 15000) return null;
    return { rows: snap.rows ?? [], expected: snap.expected ?? {} };
  } catch {
    return null;
  }
}

/** Whether `next` undoes `last` exactly, so neither needs sending. */
function cancelsOut(last: SyncOp, next: SyncOp): boolean {
  if (last.kind === 'step' && next.kind === 'step' && !last.completes && !next.completes) {
    return last.dir === -next.dir;
  }
  return last.kind === 'complete' && next.kind === 'uncomplete';
}

/** The hourglass in a row's round mark while a multi-part habit is partly
 *  done. It pops in with a small tilt when the habit becomes partly done
 *  (`pop`), not when the page loads; named for screen readers (the row's own
 *  label also says "N / M hissə"). */
function InProgressMark({ pop }: { pop: boolean }) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      role="img"
      aria-label="Davam edir"
      className="flex"
      initial={reduce || !pop ? false : { scale: 0, rotate: -90 }}
      animate={{ scale: 1, rotate: 0 }}
      transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 18 }}
    >
      <Hourglass size={13} strokeWidth={2.5} aria-hidden />
    </motion.span>
  );
}

function xpFromLabel(label: string) {
  return Number(label.replace(/[^0-9]/g, '')) || 0;
}

// Matches habits.json's static "1s 40dq" style — real now for a backend-synced
// child (see screenTimeSeconds below), via ScreenTimeEntry, a genuinely
// separate mechanism from the focus lock (see "Focus Mode" in root CLAUDE.md).
function formatScreenTime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return hours > 0 ? `${hours}s ${minutes}dq` : `${minutes}dq`;
}

const GROUP_TINTS = ['blue-100', 'purple-100', 'green-100', 'amber-100'];
// Monday-first, matching GetHabitStreakQueryHandler's week ordering.
const AZ_DAY_LABELS = ['B.e', 'Ç.a', 'Ç', 'C.a', 'C', 'Ş', 'B'];

type HabitDayState = 'done' | 'today' | 'upcoming' | 'missed';

interface HabitRow {
  id: string;
  title: string;
  note: string;
  xpValue: number;
  done: boolean;
  /** Catalog questions the child must answer right before the task ticks.
   * Empty for one-tap tasks (and always for the local/mock path). */
  questions: HabitQuestion[];
  /** Parts the habit has today (1 = one tap). Only backend catalog habits
   * have more; local-only children always get 1. */
  targetCount: number;
  /** Parts done so far today (targetCount once done). */
  count: number;
  /** Its own animated icon, or null → the category icon fills once. */
  animIcon: HabitAnimIcon | null;
  /** The category's icon slug and tint, for the one-shot fill. */
  categoryIcon: string;
  categoryTint: string;
}

interface HabitGroup {
  key: string;
  icon: string;
  iconBg: string;
  title: string;
  rows: HabitRow[];
}

export default function HabitsPage() {
  const illustrated = useIsIllustratedTheme();
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const session = useFamilySession();
  const child = useActiveChild();
  const xp = child?.xp ?? 0;
  const addXp = useAppStore((s) => s.addXp);
  const habitDone = child?.habitDone ?? EMPTY_RECORD;
  const toggleHabit = useAppStore((s) => s.toggleHabit);
  const streakDays = child?.streakDays ?? 0;
  const addActivity = useActivityStore((s) => s.addEntry);

  // A child added through the real signup/login flow has both a familyId (on
  // the session) and a childId (on the child) — only then do real catalog +
  // completions exist to read from. A child added via the standalone "davam
  // edə bilərsən" path has neither, and keeps the exact old mock-JSON
  // behavior below, same split AddChildPage already made for signup itself.
  const useBackend = !!(session?.familyId && child?.childId);
  // Creating/configuring a habit (title, XP value, which sibling it goes to)
  // is a parent action — this page itself isn't PIN-gated (a child uses it
  // every day), so the create-habit entry point only renders once the parent
  // has actually unlocked the dashboard this session, same session flag
  // Liqalar's redeem lock already uses in the other direction.
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const today = todayIso();

  const [categories, setCategories] = useState<BackendHabitCategory[] | null>(null);
  // What each backend row shows (optimistic), mirrored in a ref so rapid taps
  // build on the latest value. See "Saving taps" below for the rest.
  const [rowView, setRowView_] = useState<Record<string, RowView>>({});
  const rowViewRef = useRef<Record<string, RowView>>({});
  const confirmedRef = useRef<Record<string, Confirmed>>({});
  // The XP each row has added to the local counter (a completion's real
  // amount, streak bonus included), so un-ticking takes back exactly that.
  const xpCountedRef = useRef<Record<string, number>>({});
  const syncRef = useRef<Record<string, RowSync>>({});
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshIdsRef = useRef<Set<string>>(new Set());
  // Counts restored after a reload for rows whose saves were still on their
  // way; kept on screen until the server shows them (see loadFromBackend).
  const expectedRef = useRef<Record<string, number>>({});

  const metaRef = useRef<Record<string, HabitRow>>({});
  // Each task's part count, from the last catalog load (rows not tapped yet
  // have no metaRef entry).
  const targetRef = useRef<Record<string, number>>({});
  const streakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Rows already partly done when the page loaded: their hourglass doesn't pop.
  const partialAtLoadRef = useRef<Set<string>>(new Set());
  const [loadError, setLoadError] = useState(false);
  // "Həftəlik Seriya" — was entirely static mock data before, even in backend
  // mode. Null until the first fetch resolves; stays null for the mock path,
  // which keeps using habitsData.weeklyStreak/useAppStore.streakDays below.
  const [streak, setStreak] = useState<HabitStreak | null>(null);
  // Real for a backend-synced child (AnimationsPage.tsx is what actually
  // accumulates it, via YoutubePlayer's onElapsedSeconds) — null until the
  // first fetch resolves, same "stays null, mock path untouched" shape as
  // `streak` above.
  const [screenTimeSeconds, setScreenTimeSeconds] = useState<number | null>(null);

  // The task whose questions dialog is open (backend path only).
  // The row stays set after closing so the dialog can animate out; `opening`
  // counts openings so each one starts with empty answers (the dialog's key).
  const [questionRow, setQuestionRow] = useState<HabitRow | null>(null);
  const [questionOpen, setQuestionOpen] = useState(false);
  const [questionOpening, setQuestionOpening] = useState(0);
  // Read by the beforeunload handler (the last part waits for its answers).
  const questionOpenRef = useRef(false);
  useEffect(() => {
    questionOpenRef.current = questionOpen;
  }, [questionOpen]);

  const [xpBursts, setXpBursts] = useState<XpBurstItem[]>([]);
  const burstIdRef = useRef(0);
  function fireXpBurst(amount: number, note?: string) {
    burstIdRef.current += 1;
    setXpBursts((prev) => [...prev, { id: burstIdRef.current, amount, note }]);
  }
  function clearXpBurst(id: number) {
    setXpBursts((prev) => prev.filter((b) => b.id !== id));
  }

  function loadFromBackend() {
    if (!session?.familyId || !child?.childId) return;
    setLoadError(false);
    Promise.all([
      fetchHabitCategories({ familyId: session.familyId, token: session.token, childId: child.childId }),
      fetchHabitCompletions(child.childId, today, session.token),
      fetchHabitStreak(child.childId, today, session.token),
      // An older backend without parts: every habit just starts at 0.
      fetchHabitProgress(child.childId, today, session.token).catch((err) => {
        console.error('Vərdiş hissələri yüklənmədi:', err);
        return [];
      }),
    ])
      .then(([cats, completions, streakResult, progressRows]) => {
        const counts = new Map(progressRows.map((p) => [p.taskId, p.count]));
        const done = new Map(completions.map((c) => [c.taskId, c.xpAwarded ?? 0]));
        const view: Record<string, RowView> = {};
        cats.forEach((cat) =>
          cat.tasks.forEach((t) => {
            const target = Math.max(1, t.targetCount ?? 1);
            targetRef.current[t.id] = target;
            const isDone = done.has(t.id);
            const confirmed: Confirmed = {
              count: isDone ? target : Math.min(counts.get(t.id) ?? 0, target - 1),
              done: isDone,
              xp: done.get(t.id) ?? 0,
            };
            confirmedRef.current[t.id] = confirmed;
            // A row with saves still on their way keeps what it shows.
            const sync = syncRef.current[t.id];
            const busy = !!sync && (sync.inFlight > 0 || sync.queue.length > 0);
            if (busy) {
              view[t.id] = rowViewRef.current[t.id] ?? { count: confirmed.count, done: confirmed.done };
            } else {
              view[t.id] = { count: confirmed.count, done: confirmed.done };
              xpCountedRef.current[t.id] = confirmed.xp;
              if (confirmed.count > 0 && !confirmed.done) partialAtLoadRef.current.add(t.id);
            }
          }),
        );
        // Saves that were on their way when the page was last reloaded or
        // left may not have reached the server yet: show the count they were
        // heading to, and re-read until the server agrees (at most ~6 s).
        const pending = readPendingSnapshot(child.childId!, today);
        if (pending) {
          Object.entries(pending.expected).forEach(([id, count]) => {
            const c = confirmedRef.current[id];
            if (!c || c.done || c.count === count) return;
            expectedRef.current[id] = count;
            view[id] = { count, done: false };
            partialAtLoadRef.current.delete(id);
            if (count > 0) partialAtLoadRef.current.add(id);
          });
          void pollPending(new Set(pending.rows));
        }
        rowViewRef.current = view;
        setRowView_(view);
        setCategories(cats);
        setStreak(streakResult);
      })
      .catch((err) => {
        console.error('Vərdişlər yüklənmədi:', err);
        setLoadError(true);
      });
  }

  async function pollPending(ids: Set<string>) {
    let left = ids;
    for (const [i, wait] of [1000, 2000, 3000].entries()) {
      await new Promise((r) => setTimeout(r, wait));
      left = await refreshFromServer(left, i === 2);
      if (left.size === 0) break;
    }
    clearPendingSnapshot();
  }

  // Completing/un-completing a task can change today's streak state (e.g. the
  // first completion of the day flips today from "not yet counted" to part of
  // the streak) — refetch just the streak after each toggle rather than the
  // whole page, so the day-circles/badge stay accurate without a full reload.
  function refreshStreak() {
    if (!session?.familyId || !child?.childId) return;
    fetchHabitStreak(child.childId, today, session.token)
      .then(setStreak)
      .catch((err) => console.error('Seriya yenilənmədi:', err));
  }

  useEffect(
    () => () => {
      if (streakTimerRef.current) clearTimeout(streakTimerRef.current);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    },
    [],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (useBackend) loadFromBackend();
  }, [useBackend, session?.familyId, child?.childId]);

  useEffect(() => {
    if (!useBackend || !session?.familyId || !child?.childId) return;
    let cancelled = false;
    fetchScreenTime(child.childId, today, session.token)
      .then((result) => {
        if (!cancelled) setScreenTimeSeconds(result.totalSeconds);
      })
      .catch((err) => console.error('Ekran vaxtı yüklənmədi:', err));
    return () => {
      cancelled = true;
    };
  }, [useBackend, session?.familyId, child?.childId, today]);

  const groups: HabitGroup[] = useMemo(() => {
    if (useBackend) {
      return (categories ?? []).map((cat, i) => ({
        key: cat.id,
        icon: cat.icon,
        iconBg: GROUP_TINTS[i % GROUP_TINTS.length],
        title: cat.title,
        rows: cat.tasks.map((t) => {
          const targetCount = Math.max(1, t.targetCount ?? 1);
          const view = rowView[t.id] ?? { count: 0, done: false };
          const done = view.done;
          return {
            id: t.id,
            title: t.title,
            note: t.note ?? (t.isCustom ? 'Ailənizin fərdi vərdişi' : ''),
            xpValue: t.xpValue,
            done,
            questions: t.questions ?? [],
            targetCount,
            count: done ? targetCount : Math.min(view.count, targetCount - 1),
            animIcon: t.animIcon ?? null,
            categoryIcon: cat.icon,
            categoryTint: GROUP_TINTS[i % GROUP_TINTS.length],
          };
        }),
      }));
    }
    return habitsData.categories.map((cat) => ({
      key: cat.key,
      icon: cat.icon,
      iconBg: cat.iconBg,
      title: cat.title,
      rows: cat.tasks.map((t, i) => ({
        id: `${cat.key}-${i}`,
        title: t.title,
        note: t.note,
        xpValue: xpFromLabel(t.xp),
        done: !!habitDone[`${cat.key}-${i}`],
        questions: [],
        targetCount: 1,
        count: habitDone[`${cat.key}-${i}`] ? 1 : 0,
        animIcon: null,
        categoryIcon: cat.icon,
        categoryTint: cat.iconBg,
      })),
    }));
  }, [useBackend, categories, rowView, habitDone]);

  // Real for backend-mode families once the first streak fetch resolves.
  // "today" and "missed" now each get their own icon+treatment below instead
  // of collapsing into a plain color-only circle — color alone isn't enough
  // to tell a past miss apart from a day that simply hasn't happened yet.
  const weeklyStreakDisplay = useMemo(() => {
    if (useBackend && streak) {
      return {
        badgeDays: streak.consecutiveDays,
        days: streak.week.map((d, i) => ({ label: AZ_DAY_LABELS[i], state: d.state })),
      };
    }
    return {
      badgeDays: streakDays,
      days: habitsData.weeklyStreak.days.map((d) => ({ ...d, state: d.state as HabitDayState })),
    };
  }, [useBackend, streak, streakDays]);

  const { todayDone, todayTotal } = useMemo(() => {
    let done = 0, total = 0;
    groups.forEach((g) => g.rows.forEach((r) => {
      total += 1;
      if (r.done) done += 1;
    }));
    return { todayDone: done, todayTotal: total };
  }, [groups]);

  const nextTier = LEAGUE_TIERS.find((t) => t.threshold > xp) ?? LEAGUE_TIERS[LEAGUE_TIERS.length - 1];
  const currentTierIdx = LEAGUE_TIERS.findIndex((t) => t === nextTier);
  const prevThreshold = currentTierIdx > 0 ? LEAGUE_TIERS[currentTierIdx - 1].threshold : 0;
  const progressPercent = ((xp - prevThreshold) / (nextTier.threshold - prevThreshold)) * 100;

  // ---- Saving taps (backend path) ------------------------------------------
  // Every tap changes the row on screen at once (optimistic) and is sent at
  // once, so a reload or navigation right after it doesn't lose it:
  // - Part steps (+1/−1) don't wait for each other: the server applies them
  //   one at a time under the child's lock, and they commute.
  // - "Barrier" saves (completing, un-ticking, an answered last part) wait
  //   until that row's earlier requests are answered, and later taps wait
  //   behind them. A tap that undoes the last not-yet-sent one cancels it.
  // - Every write uses fetch keepalive, and on pagehide/hidden anything still
  //   waiting is sent at once (see the effect below).
  // - Replies can arrive out of order, so once a row's requests settle after
  //   running side by side, its count is re-read from the server (debounced).
  // - On a failure the row's waiting saves are dropped and it goes back to the
  //   server's state, with one toast.
  // - The local XP counter only moves through setRowXp, which tracks what each
  //   row has added to it, so XP is never counted twice.

  function syncOf(id: string): RowSync {
    return (syncRef.current[id] ??= { queue: [], inFlight: 0, barrierInFlight: false, parallel: false, failed: false });
  }

  function isBusy(id: string) {
    const r = syncRef.current[id];
    return !!r && (r.inFlight > 0 || r.queue.length > 0);
  }

  function setRowView(id: string, next: RowView) {
    rowViewRef.current = { ...rowViewRef.current, [id]: next };
    setRowView_(rowViewRef.current);
    if (!(next.count > 0 && !next.done)) partialAtLoadRef.current.delete(id);
  }

  function setRowXp(id: string, amount: number) {
    const before = xpCountedRef.current[id] ?? 0;
    if (amount !== before) addXp(amount - before);
    xpCountedRef.current[id] = amount;
  }

  // Streak only changes when a habit completes or un-completes; several of
  // those close together share one refresh.
  function scheduleStreakRefresh() {
    if (streakTimerRef.current) clearTimeout(streakTimerRef.current);
    streakTimerRef.current = setTimeout(refreshStreak, 700);
  }

  function enqueue(row: HabitRow, op: SyncOp) {
    metaRef.current[row.id] = row;
    const r = syncOf(row.id);
    const last = r.queue[r.queue.length - 1];
    if (last && !last.waiter && !op.waiter && cancelsOut(last, op)) {
      r.queue.pop();
      if (!isBusy(row.id)) settle(row.id);
      return;
    }
    r.queue.push(op);
    drain(row.id);
  }

  /** Start whatever in this row's queue may go now. */
  function drain(id: string, force = false) {
    const r = syncOf(id);
    while (r.queue.length > 0) {
      const op = r.queue[0];
      const barrier = isBarrier(op);
      if (!force && (r.barrierInFlight || (barrier && r.inFlight > 0))) break;
      r.queue.shift();
      start(id, op, barrier);
      if (barrier && !force) break;
    }
  }

  function start(id: string, op: SyncOp, barrier: boolean) {
    if (!session || !child?.childId) return;
    const childId = child.childId;
    const token = session.token;
    const r = syncOf(id);
    const row = metaRef.current[id];
    r.inFlight += 1;
    if (r.inFlight > 1) r.parallel = true;
    if (barrier) r.barrierInFlight = true;

    const request: Promise<{ after: Partial<Confirmed>; completion?: HabitCompletionResult }> =
      op.kind === 'uncomplete'
        ? uncompleteHabitTask(childId, id, today, token).then(() => ({ after: { count: 0, done: false, xp: 0 } }))
        : op.kind === 'complete'
          ? completeHabitTask(childId, id, today, token, op.answers).then((c) => ({
              after: { count: row.targetCount, done: true, xp: c.xpAwarded },
              completion: c,
            }))
          : stepHabitProgress(childId, { taskId: id, logDate: today, step: op.dir, answers: op.answers }, token).then(
              (res) => ({
                after: res.completed
                  ? { count: res.count, done: true, xp: res.completion?.xpAwarded }
                  : { count: res.count, done: false, xp: 0 },
                completion: res.completed ? res.completion : undefined,
              }),
            );

    request
      .then(({ after, completion }) => {
        const before = confirmedRef.current[id] ?? { count: 0, done: false, xp: 0 };
        const next: Confirmed = {
          count: after.count ?? before.count,
          done: after.done ?? before.done,
          xp: after.xp ?? before.xp,
        };
        confirmedRef.current[id] = next;
        // An answered last part wasn't shown ahead of time: show it now.
        if (!op.optimistic) {
          setRowView(id, { count: next.count, done: next.done });
          setRowXp(id, next.xp);
        }
        if (next.done && !before.done && completion) announceCompletion(row, completion, op.optimistic);
        if (next.done !== before.done) scheduleStreakRefresh();
        op.waiter?.resolve();
      })
      .catch((err) => {
        if (isWrongHabitAnswers(err)) {
          // Nothing was saved and nothing was shown ahead of time.
          op.waiter?.reject(err);
          return;
        }
        console.error('Vərdiş yadda saxlanılmadı:', err);
        const dropped = r.queue.splice(0, r.queue.length);
        op.waiter?.reject(err);
        dropped.forEach((d) => d.waiter?.reject(err));
        // The dialog shows its own error for an answered last part.
        if (!r.failed && !op.waiter) {
          toast.error(isOffline(err) ? (err as Error).message : 'Dəyişiklik yadda saxlanılmadı. Yenidən cəhd et.');
        }
        r.failed = true;
      })
      .finally(() => {
        r.inFlight -= 1;
        if (barrier) r.barrierInFlight = false;
        drain(id);
        if (!isBusy(id)) settle(id);
      });
  }

  /** A row's requests have all been answered: settle on the server's state. */
  function settle(id: string) {
    const r = syncOf(id);
    const c = confirmedRef.current[id] ?? { count: 0, done: false, xp: 0 };
    // Whether the row is complete comes from the barrier saves, which never
    // overlap, so the XP is known now.
    setRowXp(id, c.xp);
    if (r.parallel) {
      // Steps ran side by side and replies may have come back out of order:
      // read the real count. Until then, a row that didn't fail keeps what it
      // shows (what the user tapped).
      if (r.failed) setRowView(id, { count: c.count, done: c.done });
      scheduleRowRefresh(id);
    } else {
      setRowView(id, { count: c.count, done: c.done });
    }
    r.parallel = false;
    r.failed = false;
    if (!Object.keys(syncRef.current).some(isBusy)) clearPendingSnapshot();
  }

  // Re-read today's progress and completions and apply them to rows that
  // have nothing on its way. Debounced; `ids` collects the rows to check.
  function scheduleRowRefresh(id: string) {
    refreshIdsRef.current.add(id);
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      const ids = new Set(refreshIdsRef.current);
      refreshIdsRef.current.clear();
      void refreshFromServer(ids, true);
    }, 400);
  }

  /** Apply the server's progress to `ids` (rows still busy are skipped). Rows
   *  restored from before a reload keep their expected count until the
   *  server shows it, unless `final`. Returns the rows still not matching. */
  async function refreshFromServer(ids: Set<string>, final: boolean): Promise<Set<string>> {
    if (!session || !child?.childId) return new Set();
    const [progressRows, completions] = await Promise.all([
      fetchHabitProgress(child.childId, today, session.token),
      fetchHabitCompletions(child.childId, today, session.token),
    ]).catch((err) => {
      console.error('Vərdiş vəziyyəti yenilənmədi:', err);
      return [null, null] as const;
    });
    if (!progressRows || !completions) return ids;
    const counts = new Map(progressRows.map((p) => [p.taskId, p.count]));
    const done = new Map(completions.map((c) => [c.taskId, c.xpAwarded ?? 0]));
    const unmatched = new Set<string>();
    ids.forEach((id) => {
      if (isBusy(id)) return;
      const target = targetRef.current[id] ?? 1;
      const server: Confirmed = done.has(id)
        ? { count: target, done: true, xp: done.get(id) ?? 0 }
        : { count: Math.min(counts.get(id) ?? 0, target - 1), done: false, xp: 0 };
      const expected = expectedRef.current[id];
      if (!final && expected !== undefined && !server.done && server.count !== expected) {
        unmatched.add(id);
        return;
      }
      delete expectedRef.current[id];
      const before = confirmedRef.current[id];
      confirmedRef.current[id] = server;
      setRowView(id, { count: server.count, done: server.done });
      setRowXp(id, server.xp);
      if (before && before.done !== server.done) scheduleStreakRefresh();
    });
    return unmatched;
  }

  // Remembers, for a reload, which rows still had saves on their way and the
  // count each was heading to. Read back by loadFromBackend.
  function writePendingSnapshot() {
    if (!child?.childId) return;
    const expected: Record<string, number> = {};
    const busy = Object.keys(syncRef.current).filter(isBusy);
    if (busy.length === 0) return;
    busy.forEach((id) => {
      const view = rowViewRef.current[id];
      if (view && !view.done) expected[id] = view.count;
    });
    try {
      sessionStorage.setItem(
        PENDING_KEY,
        JSON.stringify({ childId: child.childId, date: today, at: Date.now(), rows: busy, expected }),
      );
    } catch {
      /* storage full or blocked: the reload just shows the server's state */
    }
  }

  function clearPendingSnapshot() {
    try {
      sessionStorage.removeItem(PENDING_KEY);
    } catch {
      /* ignore */
    }
  }

  // Before the page goes away (reload, navigation, closing, switching away):
  // send everything still waiting at once (keepalive lets it finish after
  // unload) and note what was on its way. Only the questions dialog's last
  // part can't be sent without the child's answers, so only then does the
  // browser ask before leaving.
  useEffect(() => {
    if (!useBackend) return;
    function flush() {
      Object.keys(syncRef.current).forEach((id) => drain(id, true));
      writePendingSnapshot();
    }
    function onVisibility() {
      if (document.visibilityState === 'hidden') flush();
    }
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (questionOpenRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      // Leaving the page inside the app: same as hiding it.
      flush();
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
    // The handlers read refs only; re-binding per render isn't needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useBackend]);

  // The toast, activity entry and (when it wasn't shown ahead of time) the
  // confetti and burst, once the server has confirmed a completion.
  function announceCompletion(row: HabitRow, result: HabitCompletionResult, shownAhead: boolean) {
    const bonusNote = result.bonusXp > 0 ? `🔥 ${result.streakDays} gün seriya +${result.bonusXp} XP` : undefined;
    if (!shownAhead) {
      celebrate();
      fireXpBurst(result.xpAwarded, bonusNote);
    } else if (result.bonusXp > 0) {
      // The base XP burst already showed at the tap; add the streak bonus.
      fireXpBurst(result.bonusXp, bonusNote);
    }
    toast.success(
      result.bonusXp > 0
        ? `${row.title} tamamlandı! +${result.xpAwarded} XP (${result.streakDays} günlük seriya bonusu!)`
        : `${row.title} tamamlandı! +${result.xpAwarded} XP`,
    );
    addActivity({
      type: 'habit_completed',
      text: `${child?.name ?? 'Uşaq'}: "${row.title}" tamamlandı (+${result.xpAwarded} XP)`,
    });
  }

  // The questions dialog's "Yoxla": the completing step carries the answers
  // and isn't shown ahead of time (a wrong answer must change nothing). The
  // dialog waits for this promise; a WrongHabitAnswersError marks questions.
  function submitAnswers(row: HabitRow, answers: HabitAnswer[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const op: SyncOp =
        row.targetCount > 1
          ? { kind: 'step', dir: 1, answers, optimistic: false, waiter: { resolve, reject } }
          : { kind: 'complete', answers, optimistic: false, waiter: { resolve, reject } };
      enqueue(row, op);
    }).then(() => setQuestionOpen(false));
  }

  // The "−" button: one part back while the habit is partial.
  function stepDown(row: HabitRow) {
    const view = rowViewRef.current[row.id] ?? { count: 0, done: false };
    if (view.done || view.count <= 0) return;
    setRowView(row.id, { count: view.count - 1, done: false });
    // At 0 the "−" button goes away: keep focus on the row instead of body.
    if (view.count - 1 <= 0) {
      requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(`[data-row-main="${row.id}"]`)?.focus();
      });
    }
    enqueue(row, { kind: 'step', dir: -1, optimistic: true });
  }

  function handleToggle(row: HabitRow) {
    if (useBackend) {
      if (!session || !child?.childId) return;
      const view = rowViewRef.current[row.id] ?? { count: 0, done: false };
      if (view.done) {
        // Un-tick: back to empty (the DELETE resets the parts too).
        setRowView(row.id, { count: 0, done: false });
        setRowXp(row.id, 0);
        enqueue(row, { kind: 'uncomplete', optimistic: true });
        return;
      }
      if (row.targetCount > 1 && view.count + 1 < row.targetCount) {
        setRowView(row.id, { count: view.count + 1, done: false });
        enqueue(row, { kind: 'step', dir: 1, optimistic: true });
        return;
      }
      if (row.questions.length > 0) {
        // The last part waits for the answers; nothing is sent without them.
        setQuestionRow(row);
        setQuestionOpen(true);
        setQuestionOpening((n) => n + 1);
        return;
      }
      // The completing tap: shown at once, settled by the server's answer.
      setRowView(row.id, { count: row.targetCount, done: true });
      setRowXp(row.id, row.xpValue);
      celebrate();
      fireXpBurst(row.xpValue);
      enqueue(
        row,
        row.targetCount > 1
          ? { kind: 'step', dir: 1, optimistic: true, completes: true }
          : { kind: 'complete', optimistic: true },
      );
      return;
    }

    const wasDone = row.done;
    toggleHabit(row.id, row.xpValue);
    if (!wasDone) {
      celebrate();
      fireXpBurst(row.xpValue);
      toast.success(`${row.title} tamamlandı! +${row.xpValue} XP`);
    }
  }

  return (
    <AppShell>
      <Topbar
        title={habitsData.topbar.title}
        subtitle={habitsData.topbar.subtitle.replace('{name}', child?.name ?? 'Uşaq')}
        onMenuClick={openMenu}
        actions={
          <>
            <XpPill><span className="tabular-nums">⭐ {xp.toLocaleString('az-AZ')} XP</span></XpPill>
            <NotificationBell />
            <IconButton label="Tənzimləmələr" onClick={() => navigate('/tənzimləmələr')}><SettingsIcon size={17} /></IconButton>
            <AvatarButton initials={child ? initialsOf(child.name) : undefined} />
          </>
        }
      />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
          {/* The greeting banner belongs to the "İllüstrasiyalı" theme only;
              every other theme starts straight at the progress cards. */}
          {illustrated && (
            <Card variant="soft" padding="lg" className="th-hero th-hero--stack flex items-center justify-between gap-6 overflow-hidden">
              <div className="relative">
                <h2 className="th-hero-title font-display text-h3 font-semibold text-text-900">Gündəlik Vərdişlər</h2>
                <p className="th-hero-text mt-1 text-body-sm text-text-500">
                  {child?.name ?? 'Uşaq'} üçün bugünkü tapşırıq matrisini tamamla!
                </p>
              </div>
              <ThemeArt name="kid" className="-mb-6 -mr-2 h-24 w-auto shrink-0 self-end sm:-mb-8 sm:h-[136px]" />
            </Card>
          )}

          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex flex-col gap-6">
            <Card className="th-dark-card bg-primary text-white" padding="lg">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-h4 font-semibold">Bugünkü Tərəqqi</h3>
                <span className="text-body-sm font-bold tabular-nums text-white/80">{todayDone} / {todayTotal}</span>
              </div>
              <div className="mt-4">
                <ProgressBar
                  percent={todayTotal > 0 ? (todayDone / todayTotal) * 100 : 0}
                  tone="white-on-dark"
                  trackClassName="bg-white/20"
                />
              </div>
            </Card>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatTile icon="star" art="xpStar" tint="purple-100" value={xp.toLocaleString('az-AZ')} label="Ümumi xal" />
              <StatTile icon="target" tint="blue-100" value={todayTotal} label="Aktiv vərdiş" />
              <StatTile icon="check" tint="green-100" value={todayDone} label="Tamamlanan" />
              <StatTile icon="flame" art="flame" tint="amber-100" value={`${weeklyStreakDisplay.badgeDays} gün`} label="Ardıcıl seriya" />
            </div>

            {useBackend && authedAsParent && session?.familyId && child?.childId && (
              <div data-tour="habits-new">
              <NewHabitCard
                familyId={session.familyId}
                token={session.token}
                activeChildId={child.childId}
                onCreated={loadFromBackend}
              />
              </div>
            )}

            {useBackend && !categories && !loadError && (
              <Card padding="lg"><LoadingState inline /></Card>
            )}
            {useBackend && loadError && (
              <Card padding="lg">
                <ErrorState inline message="Vərdişlər yüklənmədi." onRetry={loadFromBackend} />
              </Card>
            )}
            {useBackend && categories && categories.length === 0 && (
              <Card padding="lg">
                <EmptyState compact title="Hələ heç bir vərdiş kateqoriyası yoxdur." />
              </Card>
            )}

            {groups.map((group, groupIndex) => {
              const doneInCat = group.rows.filter((r) => r.done).length;
              return (
                <Card key={group.key} padding="lg">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <IconTile icon={<Icon name={group.icon} size={20} />} tint={group.iconBg} />
                      <h3 className="font-display text-h4 font-semibold text-text-900">{group.title}</h3>
                    </div>
                    <span className="text-body-sm font-bold text-text-500">
                      <span className="tabular-nums">{doneInCat} / {group.rows.length}</span> tamamlandı
                    </span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {group.rows.map((row, rowIndex) => {
                      const multi = row.targetCount > 1;
                      const partial = multi && !row.done && row.count > 0;
                      const lastPart = !row.done && row.count + 1 >= row.targetCount;
                      return (
                      <div
                        key={row.id}
                        data-tour={groupIndex === 0 && rowIndex === 0 ? 'habits-first-task' : undefined}
                        className={`flex min-w-0 items-center rounded-xl ${row.done ? 'bg-success-tint' : ''}`}
                      >
                      <button
                        type="button"
                        data-row-main={row.id}
                        aria-pressed={multi ? undefined : row.done}
                        aria-label={
                          multi
                            ? `${row.title}: ${row.count} / ${row.targetCount} hissə${row.done ? ', tamamlandı' : ''}`
                            : undefined
                        }
                        aria-haspopup={row.questions.length > 0 && lastPart ? 'dialog' : undefined}
                        onClick={() => handleToggle(row)}
                        className={`press flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-3 text-left ${
                          row.done ? '' : 'hover:bg-surface-alt'
                        }`}
                      >
                        <span
                          className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                            row.done
                              ? 'border-success bg-success text-white'
                              : partial
                                ? 'border-amber-500 bg-amber-100 text-amber-text'
                                : 'border-border'
                          }`}
                        >
                          {row.done && <Check size={14} aria-hidden />}
                          {partial && <InProgressMark pop={!partialAtLoadRef.current.has(row.id)} />}
                        </span>
                        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-surface ring-1 ring-border-soft">
                          {row.animIcon ? (
                            <HabitProgressIcon
                              icon={row.animIcon}
                              level={row.count / row.targetCount}
                              segments={row.targetCount}
                              size={34}
                            />
                          ) : (
                            <HabitFillIcon
                              icon={row.categoryIcon}
                              filled={row.done}
                              size={22}
                              className={TINT_TEXT[row.categoryTint] ?? 'text-primary'}
                            />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-body font-semibold ${row.done ? 'text-text-500 line-through' : 'text-text-900'}`}>
                            {row.title}
                          </span>
                          {row.note && <span className="block text-caption text-text-500">{row.note}</span>}
                          {multi && (
                            <span
                              aria-hidden
                              className={`mt-1 mr-1.5 inline-flex items-center rounded-full px-2 py-0.5 text-caption font-bold tabular-nums ${
                                row.done ? 'bg-success text-white' : 'bg-blue-50 text-blue-700'
                              }`}
                            >
                              {row.count}/{row.targetCount}
                            </span>
                          )}
                          {row.questions.length > 0 && !row.done && (
                            <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 text-caption font-bold text-purple-700">
                              <HelpCircle size={12} aria-hidden /> {row.questions.length} sual
                            </span>
                          )}
                        </span>
                        <span className={`shrink-0 text-body-sm font-bold tabular-nums ${row.done ? 'text-success' : 'text-text-500'}`}>
                          +{row.xpValue} XP
                        </span>
                      </button>
                      {partial && (
                        <button
                          type="button"
                          onClick={() => stepDown(row)}
                          aria-label={`${row.title}: bir hissəni geri al`}
                          title="Bir hissəni geri al"
                          className="press focus-ring mr-1.5 flex size-10 shrink-0 items-center justify-center rounded-full text-text-500 hover:bg-surface-alt hover:text-text-900"
                        >
                          <Minus size={16} aria-hidden />
                        </button>
                      )}
                      </div>
                      );
                    })}
                  </div>
                </Card>
              );
            })}
          </div>

          <div className="flex flex-col gap-6">
            <Card padding="lg">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="font-display font-semibold text-text-900">Həftəlik Seriya</h3>
                <span className="rounded-full bg-sand-tint px-3 py-1 text-caption font-bold text-sand-text">🔥 {weeklyStreakDisplay.badgeDays} GÜN</span>
              </div>
              <div className="flex justify-between gap-1">
                {weeklyStreakDisplay.days.map((d) => (
                  <div key={d.label} className="flex flex-col items-center gap-1.5">
                    <div
                      className={`flex size-8 items-center justify-center rounded-full text-xs font-bold ${
                        d.state === 'done'
                          ? 'bg-success text-white'
                          : d.state === 'today'
                            ? 'bg-primary text-white'
                            : d.state === 'missed'
                              ? 'bg-error-tint text-error'
                              : 'bg-border text-text-400'
                      }`}
                    >
                      {d.state === 'done' && <Icon name="check" size={13} />}
                      {d.state === 'today' && <Clock size={13} />}
                      {d.state === 'missed' && <X size={13} />}
                    </div>
                    <span className="text-caption text-text-500">{d.label}</span>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="th-dark-card relative overflow-visible bg-primary text-white" padding="lg">
              <XpBurst items={xpBursts} onDone={clearXpBurst} />
              <ThemeArt name="xpStar" className="pointer-events-none absolute -right-2 -top-4 h-20 w-auto drop-shadow-lg" />
              <div className={`flex items-center gap-3 ${illustrated ? 'pr-14' : ''}`}>
                <span className="flex size-11 items-center justify-center rounded-full bg-white/15 text-white">
                  <Icon name="star" size={20} />
                </span>
                <div>
                  <p className="font-display text-h4 font-semibold tabular-nums">{xp.toLocaleString('az-AZ')} XP</p>
                  <p className="text-body-sm text-white/75">Növbəti: {nextTier.threshold.toLocaleString('az-AZ')} XP</p>
                </div>
              </div>
              <div className="mt-4">
                <ProgressBar percent={progressPercent} tone="white-on-dark" trackClassName="bg-white/20" />
              </div>
            </Card>

            <Card padding="lg" className="relative overflow-hidden">
              <ThemeArt name="calendar" className="pointer-events-none absolute right-4 top-3 h-12 w-auto" />
              <h3 className="mb-4 font-display font-semibold text-text-900">Bugünkü Xülasə</h3>
              <div className="relative flex items-center gap-3">
                <IconTile icon={<Icon name="timer" size={20} />} tint="blue-100" />
                <div>
                  <p className="font-bold text-text-900">
                    {useBackend
                      ? screenTimeSeconds !== null
                        ? formatScreenTime(screenTimeSeconds)
                        : '...'
                      : habitsData.todayStats[1].value}
                  </p>
                  <p className="text-caption text-text-500">Bugünkü ekran vaxtı</p>
                </div>
              </div>
            </Card>
          </div>
          </div>
        </div>
      </main>
      {questionRow && (
        <HabitQuestionsDialog
          key={`${questionRow.id}-${questionOpening}`}
          open={questionOpen}
          taskTitle={questionRow.title}
          questions={questionRow.questions}
          onClose={() => setQuestionOpen(false)}
          onSubmit={(answers) => submitAnswers(questionRow, answers)}
        />
      )}
    </AppShell>
  );
}

/** A small colorful stat tile — the "Ümumi xal / Aktiv vərdiş / Tamamlanan /
 * Ardıcıl seriya" row the PDF's primary Habits mockup shows under "Bugünkü
 * Tərəqqi", built entirely from values this page already computes (no new
 * data fetch). */
function StatTile({
  icon,
  art,
  tint,
  value,
  label,
}: {
  icon: string;
  /** Illustration used instead of the icon under the illustrated theme. */
  art?: ThemeArtName;
  tint: string;
  value: string | number;
  label: string;
}) {
  const illustrated = useIsIllustratedTheme();
  return (
    <Card padding="sm" className={`th-stat th-stat--${tint.split('-')[0]} flex flex-col gap-2`}>
      {illustrated && art ? (
        <ThemeArt name={art} className="h-9 w-auto self-start" />
      ) : (
        <IconTile icon={<Icon name={icon} size={16} />} tint={tint} size="sm" className="th-stat-icon" />
      )}
      <div>
        <p className="font-display text-h4 font-semibold tabular-nums text-text-900">{value}</p>
        <p className="text-caption text-text-500">{label}</p>
      </div>
    </Card>
  );
}

/** Moved here from SettingsPage.tsx — "there should be places to add habits"
 * for the family itself, now with a per-child assignment picker
 * (HabitTaskAssignment, see backend/README.md) instead of silently going to
 * every child in the family. Capped at MAX_FAMILY_TASKS/family and
 * MAX_TASK_XP/task — enforced again server-side, this is just so the form
 * can disable itself instead of waiting on a 409/400 round trip. */
function NewHabitCard({
  familyId,
  token,
  activeChildId,
  onCreated,
}: {
  familyId: string;
  token: string;
  activeChildId: string;
  onCreated: () => void;
}) {
  const allChildren = useAppStore((s) => s.children).filter((c) => !!c.childId);
  const [categories, setCategories] = useState<BackendHabitCategory[] | null>(null);
  const [customCount, setCustomCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [xpValue, setXpValue] = useState('5');
  const [selectedChildIds, setSelectedChildIds] = useState<string[]>(() => [activeChildId]);
  const [submitting, setSubmitting] = useState(false);

  function load() {
    fetchHabitCategories({ familyId, token })
      .then((cats) => {
        setCategories(cats);
        setCategoryId((current) => current || cats[0]?.id || '');
        setCustomCount(cats.flatMap((c) => c.tasks.filter((t) => t.isCustom)).length);
      })
      .catch((err) => console.error('Vərdişlər yüklənmədi:', err));
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [familyId]);

  const atLimit = customCount >= MAX_FAMILY_TASKS;

  function toggleChild(childId: string) {
    setSelectedChildIds((prev) =>
      prev.includes(childId) ? prev.filter((id) => id !== childId) : [...prev, childId],
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!categoryId) {
      toast.error('Kateqoriya seçin.');
      return;
    }
    if (!title.trim()) {
      toast.error('Vərdişin başlığı tələb olunur.');
      return;
    }
    const xp = Number(xpValue);
    if (!Number.isFinite(xp) || xp <= 0 || xp > MAX_TASK_XP) {
      toast.error(`XP 1 ilə ${MAX_TASK_XP} arasında olmalıdır.`);
      return;
    }
    if (selectedChildIds.length === 0) {
      toast.error('Ən azı bir uşaq seçin.');
      return;
    }
    setSubmitting(true);
    try {
      await createFamilyHabitTask(
        familyId,
        { categoryId, title: title.trim(), note: note.trim() || undefined, xpValue: xp, childIds: selectedChildIds },
        token,
      );
      toast.success(`"${title.trim()}" vərdişi əlavə edildi.`);
      setTitle('');
      setNote('');
      setXpValue('5');
      setSelectedChildIds([activeChildId]);
      setOpen(false);
      load();
      onCreated();
    } catch (err) {
      toast.error(isOffline(err) ? (err as Error).message : 'Vərdiş əlavə edilə bilmədi.');
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)} variant="secondary" size="sm" disabled={atLimit || !categories}>
        <Plus size={15} /> {atLimit ? `Limitə çatdınız (${customCount}/${MAX_FAMILY_TASKS})` : 'Yeni Vərdiş'}
      </Button>
    );
  }

  return (
    <Card padding="lg">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="font-display font-semibold text-text-900">Yeni Vərdiş</h3>
        <span className="text-caption font-bold tabular-nums text-text-500">{customCount} / {MAX_FAMILY_TASKS}</span>
      </div>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">KATEQORİYA</span>
          <Select variant="bold"
            value={categoryId}
            onChange={setCategoryId}
            options={(categories ?? []).map((c) => ({ value: c.id, label: c.title }))}
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">BAŞLIQ</span>
          <Input
            variant="bold"
            size="sm"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Otağı yığışdırmaq"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">QEYD (OPSİONAL)</span>
          <Input
            variant="bold"
            size="sm"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Qeyd"
          />
        </label>
        <label>
          <span className="mb-1.5 block text-caption font-bold text-text-700">XP (maks. {MAX_TASK_XP})</span>
          <Input
            variant="bold"
            size="sm"
            fullWidth={false}
            value={xpValue}
            onChange={(e) => setXpValue(e.target.value)}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_TASK_XP}
            className="w-28"
          />
        </label>
        {allChildren.length > 1 && (
          <fieldset>
            <legend className="mb-1.5 block text-caption font-bold text-text-700">KİMƏ AİD OLSUN</legend>
            <div className="flex flex-wrap gap-2">
              {allChildren.map((c) => {
                const selected = selectedChildIds.includes(c.childId!);
                return (
                  <button
                    key={c.localId}
                    type="button"
                    onClick={() => toggleChild(c.childId!)}
                    aria-pressed={selected}
                    className={`flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-body-sm font-semibold transition-colors ${
                      selected ? 'border-success bg-success-tint text-success' : 'border-border text-text-500'
                    }`}
                  >
                    {c.avatar && <span>{c.avatar}</span>}
                    <span>{c.name}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="success" loading={submitting}>
            <Sparkles size={14} /> Yarat
          </Button>
          <Button type="button" onClick={() => setOpen(false)} variant="ghost" size="sm">
            Ləğv et
          </Button>
        </div>
      </form>
    </Card>
  );
}
