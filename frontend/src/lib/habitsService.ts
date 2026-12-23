/**
 * HABITS SERVICE — backed by the real SimartBackend.Api
 * -------------------------------------------------------
 * `GET /api/habits/categories`, `POST /api/habits/categories`,
 * `POST /api/habits/categories/{id}/tasks` (admin catalog management — see
 * backend/README.md), plus the family-facing additions:
 * `POST /api/habits/families/{familyId}/tasks` (a parent creating their own
 * custom habit, capped at MAX_FAMILY_TASKS per family and MAX_TASK_XP per
 * task — enforced again server-side, this is just for instant UI feedback)
 * and the per-child completion endpoints
 * (`POST`/`DELETE /api/habits/children/{childId}/completions`,
 * `GET .../completions?logDate=`). `fetchHabitCategories` now takes an
 * optional `{ familyId, token }` — omit it for the admin-catalog-only view
 * (AdminHabitsPage), pass it for the family view (HabitsPage/SettingsPage),
 * which also includes that family's own custom tasks (`isCustom: true` on
 * the returned HabitTask).
 */
import { sessionFetchOrOffline } from './adminSession';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export const MAX_FAMILY_TASKS = 5;
export const MAX_TASK_XP = 10;

export interface HabitTask {
  id: string;
  categoryId: string;
  title: string;
  note: string | null;
  xpValue: number;
  /** True for a task a parent created for their own family (see
   * CreateFamilyHabitTaskCommand) — false for the shared admin catalog. */
  isCustom: boolean;
  /** How many parts the habit has today (1 = a single tap, as before). Older
   * backends may omit it: read it as `task.targetCount ?? 1`. */
  targetCount?: number;
  /** One of HABIT_ANIM_ICONS, or null to animate the category icon. */
  animIcon?: HabitAnimIcon | null;
  /** Multiple-choice questions an admin attached to a catalog task (never
   * on a family's own task). Always an array; never carries correctness.
   * Older backends may omit it, so read it as `task.questions ?? []`. */
  questions?: HabitQuestion[];
}

/** Admin limits on a task's questions — enforced again server-side (400). */
export const MAX_TASK_QUESTIONS = 10;
export const MIN_QUESTION_OPTIONS = 2;
export const MAX_QUESTION_OPTIONS = 6;

/** The animated icons a habit can have (see HabitProgressIcon). */
export const HABIT_ANIM_ICONS = [
  'droplet', 'tooth', 'apple', 'run', 'backpack', 'moon', 'toybox', 'screen',
  'book', 'clock', 'checklist', 'magnifier', 'speech', 'question', 'puzzle', 'bulb',
  'heart', 'hands', 'gift', 'ball', 'palette', 'leaf', 'dice',
] as const;
export type HabitAnimIcon = (typeof HABIT_ANIM_ICONS)[number];
export const MAX_TARGET_COUNT = 20;

export interface HabitQuestionOption {
  id: string;
  text: string;
}

/** A question as the child sees it: no correctness. `multiple` means more
 * than one option is correct, so the UI shows checkboxes. */
export interface HabitQuestion {
  id: string;
  text: string;
  multiple: boolean;
  options: HabitQuestionOption[];
}

/** GET /api/habits/tasks/{taskId} (admin only) — the task with correct marks. */
export interface AdminHabitQuestion {
  id: string;
  text: string;
  multiple: boolean;
  options: (HabitQuestionOption & { isCorrect: boolean })[];
}

export interface AdminHabitTask {
  id: string;
  categoryId: string;
  title: string;
  note: string | null;
  xpValue: number;
  isCustom: false;
  targetCount?: number;
  animIcon?: HabitAnimIcon | null;
  questions: AdminHabitQuestion[];
}

/** The write shape for a task's questions (POST add-task, PUT update-task). */
export interface HabitQuestionInput {
  text: string;
  options: { text: string; isCorrect: boolean }[];
}

export interface UpdateHabitTaskInput {
  title: string;
  note: string | null;
  xpValue: number;
  questions: HabitQuestionInput[];
  targetCount: number;
  animIcon: HabitAnimIcon | null;
}

/** One question's answer on completion: the option ids the child picked. */
export interface HabitAnswer {
  questionId: string;
  optionIds: string[];
}

/** Thrown by completeHabitTask on 422: some answers were wrong. Only *which*
 * questions are wrong is known — never the right answers. */
export class WrongHabitAnswersError extends Error {
  readonly wrongQuestionIds: string[];
  constructor(message: string, wrongQuestionIds: string[]) {
    super(message);
    this.name = 'WrongHabitAnswersError';
    this.wrongQuestionIds = wrongQuestionIds;
  }
}

export function isWrongHabitAnswers(err: unknown): err is WrongHabitAnswersError {
  return err instanceof WrongHabitAnswersError;
}

/** A non-2xx answer. `message` is the server's `error` text when it sent one
 * (as before), else an English technical line; `serverMessage` is only the
 * server's text, so a screen can tell the two apart. */
export class HabitsApiError extends Error {
  readonly status: number;
  readonly serverMessage?: string;
  constructor(status: number, serverMessage: string | undefined, technical: string) {
    super(serverMessage ?? technical);
    this.name = 'HabitsApiError';
    this.status = status;
    this.serverMessage = serverMessage;
  }
}

export interface HabitCategory {
  id: string;
  key: string;
  title: string;
  /** Slug into the shared icon registry (src/lib/icons.tsx) — same convention
   * as every other icon slug stored in mock/backend data. */
  icon: string;
  tasks: HabitTask[];
}

export interface CreateHabitCategoryInput {
  key: string;
  title: string;
  icon: string;
}

export interface AddHabitTaskInput {
  categoryId: string;
  title: string;
  note?: string;
  xpValue: number;
  /** Optional; omitted or empty means a one-tap task as before. */
  questions?: HabitQuestionInput[];
  targetCount?: number;
  animIcon?: HabitAnimIcon | null;
}

export interface CreateFamilyHabitTaskInput {
  categoryId: string;
  title: string;
  note?: string;
  xpValue: number;
  /** Which of the family's children receive this task — at least one
   * required (400 otherwise). See HabitTaskAssignment in backend/README.md. */
  childIds: string[];
}

export interface HabitCompletion {
  id: string;
  childId: string;
  taskId: string;
  logDate: string;
  /** The XP actually granted for this completion (base task XP + any streak
   * bonus at the time it was completed) — null only if the backend somehow
   * has no ledger row for it. Needed so un-completing a task that was already
   * done before this page loaded subtracts the real amount, not the task's
   * current static xpValue (which can differ once a streak bonus applied). */
  xpAwarded: number | null;
}

/** POST .../completions' response shape — richer than HabitCompletion because
 * the "+N XP" feedback (and which streak-bonus message to show) needs the
 * base/bonus breakdown, not just the total. XpAwarded == BaseXp + BonusXp. */
export interface HabitCompletionResult {
  id: string;
  childId: string;
  taskId: string;
  logDate: string;
  xpAwarded: number;
  baseXp: number;
  bonusXp: number;
  streakDays: number;
}

async function requestJson<TResult>(path: string, init?: RequestInit): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new HabitsApiError(
      response.status,
      problem?.error,
      `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`,
    );
  }

  return (await response.json()) as TResult;
}

/** For the DELETE endpoints — 204 No Content on success, no body to parse. */
async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new HabitsApiError(
      response.status,
      problem?.error,
      `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`,
    );
  }
}

export function fetchHabitCategories(opts?: { familyId: string; token: string; childId?: string }): Promise<HabitCategory[]> {
  const path = opts
    ? `/api/habits/categories?familyId=${opts.familyId}${opts.childId ? `&childId=${opts.childId}` : ''}`
    : '/api/habits/categories';
  const headers = opts ? { Authorization: `Bearer ${opts.token}` } : undefined;
  return requestJson<HabitCategory[]>(path, { headers });
}

export function createHabitCategory(input: CreateHabitCategoryInput, token: string): Promise<HabitCategory> {
  return requestJson<HabitCategory>('/api/habits/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
}

export function addHabitTask(input: AddHabitTaskInput, token: string): Promise<HabitTask> {
  const { categoryId, ...body } = input;
  return requestJson<HabitTask>(`/api/habits/categories/${categoryId}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

/** A parent creating a custom habit for their own family — backend-enforced caps:
 * MAX_FAMILY_TASKS per family (409 once exceeded), MAX_TASK_XP per task (400). */
export function createFamilyHabitTask(
  familyId: string,
  input: CreateFamilyHabitTaskInput,
  token: string,
): Promise<HabitTask> {
  return requestJson<HabitTask>(`/api/habits/families/${familyId}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
}

/** One of the family's own (custom) habits, as the parent's Settings list
 * shows it: GET /api/habits/families/{familyId}/tasks. `childIds` are the
 * children it was assigned to. */
export interface FamilyHabitTask {
  id: string;
  categoryId: string;
  categoryTitle: string;
  title: string;
  note: string | null;
  xpValue: number;
  childIds: string[];
}

/** The family's non-deleted custom habits (parent token only), sorted by
 * category then title by the server. */
export function fetchFamilyHabitTasks(familyId: string, token: string): Promise<FamilyHabitTask[]> {
  return requestJson<FamilyHabitTask[]>(`/api/habits/families/${familyId}/tasks`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Soft-deletes one of the family's custom habits (parent token only): 204,
 * or 404 when it's unknown or already deleted. Past completions and XP stay. */
export function deleteFamilyHabitTask(familyId: string, taskId: string, token: string): Promise<void> {
  return requestVoid(`/api/habits/families/${familyId}/tasks/${taskId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function fetchHabitCompletions(childId: string, logDate: string, token: string): Promise<HabitCompletion[]> {
  return requestJson<HabitCompletion[]>(`/api/habits/children/${childId}/completions?logDate=${logDate}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export interface HabitStreakDay {
  /** ISO 'YYYY-MM-DD' */
  date: string;
  state: 'done' | 'today' | 'upcoming' | 'missed';
}

export interface HabitStreak {
  /** The "🔥 N GÜN" badge — see GetHabitStreakQueryHandler for exactly how
   * today counts before it has its own completion yet. */
  consecutiveDays: number;
  /** Always 7 entries, Monday through Sunday, for whichever week contains `today`. */
  week: HabitStreakDay[];
}

/** GET /api/habits/children/{childId}/streak — backs HabitsPage.tsx's "Həftəlik
 * Seriya" widget, previously entirely static mock data even for a real backend
 * account. `today` is required (same reasoning as logDate everywhere else in
 * this file — only the caller knows the child's local "today"). */
export function fetchHabitStreak(childId: string, today: string, token: string): Promise<HabitStreak> {
  return requestJson<HabitStreak>(`/api/habits/children/${childId}/streak?today=${today}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Idempotent — completing an already-completed task just returns the amount
 * it was already granted, not a fresh (and possibly different) streak bonus.
 * A task with questions needs `answers`; if any is wrong the backend answers
 * 422 and this throws a WrongHabitAnswersError (nothing saved, no XP). */
export function completeHabitTask(
  childId: string,
  taskId: string,
  logDate: string,
  token: string,
  answers?: HabitAnswer[],
): Promise<HabitCompletionResult> {
  return postWithAnswers<HabitCompletionResult>(
    `/api/habits/children/${childId}/completions`,
    answers ? { taskId, logDate, answers } : { taskId, logDate },
    token,
  );
}

/** A POST that can answer 422 with wrong question ids (completion and the
 * final part of a multi-part habit). */
async function postWithAnswers<TResult>(path: string, body: unknown, token: string): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    // A tap's save finishes even if the page is reloaded or left right after
    // (the bodies are tiny, far under keepalive's 64 KB limit).
    keepalive: true,
  });
  if (response.status === 422) {
    const body = (await response.json().catch(() => null)) as
      | { error?: string; wrongQuestionIds?: string[] }
      | null;
    throw new WrongHabitAnswersError(body?.error ?? 'Bəzi cavablar yanlışdır.', body?.wrongQuestionIds ?? []);
  }
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new HabitsApiError(response.status, problem?.error, `POST ${path} failed: ${response.status} ${response.statusText}`);
  }
  return (await response.json()) as TResult;
}

/** Today's partial progress of multi-part habits (only rows with count > 0;
 * a completed task shows count = targetCount). */
export interface HabitProgress {
  taskId: string;
  count: number;
  targetCount: number;
}

export function fetchHabitProgress(childId: string, date: string, token: string): Promise<HabitProgress[]> {
  return requestJson<HabitProgress[]>(`/api/habits/children/${childId}/progress?date=${date}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export interface HabitProgressStepResult {
  count: number;
  targetCount: number;
  completed: boolean;
  /** Set when this step (or an earlier one today) completed the habit. */
  completion?: HabitCompletionResult;
}

/** POST /api/habits/children/{childId}/progress — one part up (+1) or down
 * (−1). The step that reaches the count completes the habit and pays XP; if
 * the habit has questions, that step needs `answers` and a wrong one throws
 * a WrongHabitAnswersError (nothing saved). −1 from full removes the
 * completion and its XP. */
export function stepHabitProgress(
  childId: string,
  input: { taskId: string; logDate: string; step: 1 | -1; answers?: HabitAnswer[] },
  token: string,
): Promise<HabitProgressStepResult> {
  return postWithAnswers<HabitProgressStepResult>(`/api/habits/children/${childId}/progress`, input, token);
}

/** GET /api/habits/tasks/{taskId} — admin only; the task with correct marks. */
export function fetchAdminHabitTask(taskId: string, token: string): Promise<AdminHabitTask> {
  return requestJson<AdminHabitTask>(`/api/habits/tasks/${taskId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** PUT /api/habits/tasks/{taskId} — admin only; replaces title, note, XP and
 * every question. 400s carry Azerbaijani messages meant to be shown as is. */
export function updateHabitTask(taskId: string, input: UpdateHabitTaskInput, token: string): Promise<AdminHabitTask> {
  return requestJson<AdminHabitTask>(`/api/habits/tasks/${taskId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
}

/** Idempotent — un-completing a task that isn't currently completed is a no-op. */
export function uncompleteHabitTask(childId: string, taskId: string, logDate: string, token: string): Promise<void> {
  return requestVoid(`/api/habits/children/${childId}/completions/${taskId}?logDate=${logDate}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    // Survives a reload or navigation right after the tap, like the POSTs.
    keepalive: true,
  });
}

/** GET /api/habits/children/{childId}/xp — the real, authoritative total XP
 * (the same XpTransaction ledger sum a redeem/donate attempt checks
 * server-side). The frontend's own `child.xp` is a local, optimistically
 * updated counter that can drift from this (e.g. a streak bonus computed
 * server-side that the local "+N XP" guess didn't know about) — reconciling
 * against this on page load avoids a child/parent seeing "enough" XP locally
 * and then getting a real 400 on an actual spend. */
export function fetchChildXp(childId: string, token: string): Promise<number> {
  return requestJson<{ totalXp: number }>(`/api/habits/children/${childId}/xp`, {
    headers: { Authorization: `Bearer ${token}` },
  }).then((r) => r.totalXp);
}
