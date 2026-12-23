/**
 * EXAM SERVICE — the Go exam service (backend/internal/exam)
 * -----------------------------------------------------------
 * Authoring (admin or teacher token), classes (teacher; parents join with a
 * code), assigning, results, hand grading, and the child side (family token).
 * Validation errors from this service are already Azerbaijani, so pages can
 * show `err.message` directly.
 */
import { sessionFetchOrOffline } from './adminSession';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

async function request<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), { ...init, headers });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    const message =
      problem?.error ??
      (response.status === 401
        ? 'Sessiyanın vaxtı bitib, yenidən daxil olun.'
        : response.status === 403
          ? 'Bu əməliyyata icazəniz yoxdur.'
          : 'Əməliyyat uğursuz oldu.');
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** The HTTP status of a failed request, if the server answered. */
export const errorStatus = (err: unknown): number | undefined => (err as { status?: number } | null)?.status;

const post = <T>(path: string, token: string, body?: unknown) =>
  request<T>(path, { method: 'POST', token, body: body === undefined ? undefined : JSON.stringify(body) });

// ---------------------------------------------------------------- types

export type ExamKind = 'exam' | 'quiz';
export type QuestionType = 'single' | 'multiple' | 'open';

export interface ExamOption {
  id?: string;
  text: string;
  isCorrect?: boolean;
}

export interface ExamQuestion {
  id?: string;
  type: QuestionType;
  text: string;
  points: number;
  timeLimitSeconds?: number;
  modelAnswer?: string;
  options: ExamOption[];
  /** Live quiz: a correct answer scores twice. */
  doublePoints?: boolean;
}

export interface ExamSummary {
  id: string;
  kind: ExamKind;
  title: string;
  description: string;
  timeLimitMinutes: number | null;
  status: 'draft' | 'published';
  createdAt: string;
  updatedAt: string;
  questionCount: number;
  maxScore: number;
  /** Someone started it: questions can't change any more (copy it instead). */
  locked: boolean;
  assignmentCount: number;
  /** Exams: false = results stay hidden from children until declared. */
  showResultsImmediately: boolean;
  resultsReleasedAt: string | null;
  /** Quizzes: right answer + points after each question / podium + review at the end. */
  quizRevealEach: boolean;
  quizRevealEnd: boolean;
  /** Quizzes: after the time is up, show the results briefly and move on. */
  quizAutoAdvance: boolean;
}

export interface ExamDetail extends ExamSummary {
  questions: ExamQuestion[];
}

export interface ExamInput {
  kind: ExamKind;
  title: string;
  description: string;
  timeLimitMinutes: number | null;
  questions: ExamQuestion[];
  showResultsImmediately: boolean;
  quizRevealEach: boolean;
  quizRevealEnd: boolean;
  quizAutoAdvance: boolean;
}

export interface Assignment {
  id: string;
  classId: string | null;
  className: string | null;
  minAge: number | null;
  maxAge: number | null;
  /** The exam can't be opened before this (null = right away). */
  startsAt: string | null;
  dueAt: string | null;
  createdAt: string;
  startedCount: number;
  submittedCount: number;
}

export interface AssignmentInput {
  classId?: string;
  minAge?: number;
  maxAge?: number;
  startsAt?: string;
  dueAt?: string;
}

export type AttemptStatus = 'in_progress' | 'pending_review' | 'graded';

export interface ResultRow {
  attemptId: string;
  childName: string;
  /** The student's school (author views only), null when none. */
  school?: string | null;
  className: string | null;
  status: AttemptStatus;
  score: number | null;
  maxScore: number;
  xpAwarded: number | null;
  startedAt: string;
  submittedAt: string | null;
  /** Times the child left the full-screen exam panel. */
  focusViolations: number;
}

export interface GradingAnswer {
  questionId: string;
  question: string;
  maxPoints: number;
  modelAnswer: string;
  textAnswer: string;
  pointsAwarded: number | null;
}

export interface GradingItem {
  attemptId: string;
  examId: string;
  examTitle: string;
  childName: string;
  /** The student's school (author views only), null when none. */
  school?: string | null;
  className: string | null;
  submittedAt: string;
  answers: GradingAnswer[];
}

export interface ResultQuestion extends ExamQuestion {
  id: string;
  selectedOptionIds: string[];
  textAnswer: string;
  pointsAwarded: number | null;
  feedback: string;
}

export interface AttemptResult {
  attemptId: string;
  examTitle: string;
  childName?: string;
  /** The student's school (author views only), null when none. */
  school?: string | null;
  status: AttemptStatus;
  score: number | null;
  maxScore: number;
  xpAwarded: number | null;
  startedAt: string;
  submittedAt: string | null;
  questions: ResultQuestion[];
  /** false while results are hidden: no score, points or correct marks. */
  resultsVisible: boolean;
  focusViolations: number;
}

export interface ClassSummary {
  id: string;
  name: string;
  joinCode: string;
  createdAt: string;
  memberCount: number;
  members?: { childId: string; name: string; age: number | null; school?: string | null; joinedAt: string }[];
}

export interface ChildClass {
  id: string;
  name: string;
  teacherName: string;
  joinedAt: string;
}

/** upcoming: assigned, but its start time hasn't come yet. */
export type ChildExamStatus = 'upcoming' | 'new' | 'expired' | AttemptStatus;

export interface ChildExam {
  assignmentId: string;
  examId: string;
  title: string;
  description: string;
  timeLimitMinutes: number | null;
  questionCount: number;
  maxScore: number;
  className: string | null;
  dueAt: string | null;
  assignedAt: string;
  /** When the exam opens (null = already open). */
  startsAt: string | null;
  /** Time left until it opens, measured on the server (null once open). */
  startsInMs: number | null;
  attemptId: string | null;
  status: ChildExamStatus;
  score: number | null;
  xpAwarded: number | null;
  startedAt: string | null;
  submittedAt: string | null;
  /** false while the author keeps results hidden (score and XP omitted). */
  resultsVisible: boolean;
  /** "admin": SİMART's exams (taken in the exam panel); "class": a teacher's. */
  source: 'admin' | 'class';
}

/** A question as a child sees it while taking the exam (no answers). */
export interface TakerQuestion {
  id: string;
  type: QuestionType;
  text: string;
  points: number;
  options: { id: string; text: string }[];
}

export interface AttemptStart {
  attemptId: string;
  title: string;
  description: string;
  startedAt: string;
  deadline: string | null;
  serverTime: string;
  questions: TakerQuestion[];
  /** Autosaved answers: resume on another tab or device. */
  savedAnswers: { questionId: string; optionIds: string[]; text: string }[];
}

export interface AnswerInput {
  questionId: string;
  optionIds?: string[];
  text?: string;
}

// ---------------------------------------------------------------- authoring

export const listExams = (token: string, kind: ExamKind) =>
  request<ExamSummary[]>(`/api/exams?kind=${kind}`, { token });
export const getExam = (id: string, token: string) => request<ExamDetail>(`/api/exams/${id}`, { token });
export const createExam = (input: ExamInput, token: string) => post<ExamDetail>('/api/exams', token, input);
export const updateExam = (id: string, input: ExamInput, token: string) =>
  request<ExamDetail>(`/api/exams/${id}`, { method: 'PUT', token, body: JSON.stringify(input) });
export const deleteExam = (id: string, token: string) =>
  request<void>(`/api/exams/${id}`, { method: 'DELETE', token });
export const publishExam = (id: string, token: string) => post<ExamDetail>(`/api/exams/${id}/publish`, token);
export const copyExam = (id: string, token: string) => post<ExamDetail>(`/api/exams/${id}/copy`, token);
/** Declare an exam's results: children see scores and answers, XP is paid. */
export const releaseResults = (id: string, token: string) => post<ExamDetail>(`/api/exams/${id}/release`, token);

export const listAssignments = (examId: string, token: string) =>
  request<Assignment[]>(`/api/exams/${examId}/assignments`, { token });
export const createAssignment = (examId: string, input: AssignmentInput, token: string) =>
  post<Assignment>(`/api/exams/${examId}/assignments`, token, input);
export const deleteAssignment = (id: string, token: string) =>
  request<void>(`/api/exam-assignments/${id}`, { method: 'DELETE', token });
export const examResults = (examId: string, token: string) =>
  request<ResultRow[]>(`/api/exams/${examId}/results`, { token });

export const gradingQueue = (token: string) => request<GradingItem[]>('/api/exam-grading', { token });
export const gradeAttempt = (
  attemptId: string,
  answers: { questionId: string; points: number; feedback: string }[],
  token: string,
) => post<AttemptResult>(`/api/exam-attempts/${attemptId}/grade`, token, { answers });

/** A submitted attempt's result (the child's family, or the exam's author). */
export const getAttempt = (attemptId: string, token: string) =>
  request<AttemptResult>(`/api/exam-attempts/${attemptId}`, { token });

// ---------------------------------------------------------------- classes

export const listClasses = (token: string) => request<ClassSummary[]>('/api/classes', { token });
export const getClass = (id: string, token: string) => request<ClassSummary>(`/api/classes/${id}`, { token });
export const createClass = (name: string, token: string) => post<ClassSummary>('/api/classes', token, { name });
export const renameClass = (id: string, name: string, token: string) =>
  request<ClassSummary>(`/api/classes/${id}`, { method: 'PATCH', token, body: JSON.stringify({ name }) });
export const deleteClass = (id: string, token: string) =>
  request<void>(`/api/classes/${id}`, { method: 'DELETE', token });
export const regenerateClassCode = (id: string, token: string) => post<ClassSummary>(`/api/classes/${id}/code`, token);
export const removeClassMember = (classId: string, childId: string, token: string) =>
  request<void>(`/api/classes/${classId}/members/${childId}`, { method: 'DELETE', token });

// parent side
export const joinClass = (code: string, childId: string, token: string) =>
  post<ChildClass>('/api/classes/join', token, { code, childId });
/** A child account joining a class for itself (its own token; no childId). */
export const joinClassSelf = (code: string, token: string) => post<ChildClass>('/api/classes/join', token, { code });
export const childClasses = (childId: string, token: string) =>
  request<ChildClass[]>(`/api/classes/children/${childId}`, { token });
export const leaveClass = (classId: string, childId: string, token: string) =>
  request<void>(`/api/classes/${classId}/children/${childId}`, { method: 'DELETE', token });

// ---------------------------------------------------------------- child side

/** source "admin" = the exam panel's list, "class" = the family app's. */
export const childExams = (childId: string, token: string, source?: 'admin' | 'class') =>
  request<ChildExam[]>(`/api/exam-children/${childId}${source ? `?source=${source}` : ''}`, { token });
/** One exit from the full-screen exam panel; returns the total and the limit. */
export const recordViolation = (attemptId: string, token: string) =>
  post<{ violations: number; limit: number }>(`/api/exam-attempts/${attemptId}/violations`, token);
export const startAttempt = (assignmentId: string, childId: string, token: string) =>
  post<AttemptStart>(`/api/exam-assignments/${assignmentId}/start`, token, { childId });
export const submitAttempt = (attemptId: string, answers: AnswerInput[], token: string) =>
  post<AttemptResult>(`/api/exam-attempts/${attemptId}/submit`, token, { answers });
/** Autosave: the server keeps these and hands them in if time runs out. */
export const saveAnswers = (attemptId: string, answers: AnswerInput[], token: string) =>
  request<void>(`/api/exam-attempts/${attemptId}/answers`, { method: 'PUT', token, body: JSON.stringify({ answers }) });

// ---------------------------------------------------------------- display helpers

/** "7.67" → "7,67"; whole numbers stay whole. */
export function formatScore(n: number | null | undefined): string {
  if (n == null) return '—';
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '').replace('.', ',');
}

const MONTHS_SHORT_AZ = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avq', 'sen', 'okt', 'noy', 'dek'];

/** "3 dek, 10:39" (browsers' az-AZ data has no short month names). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${d.getDate()} ${MONTHS_SHORT_AZ[d.getMonth()]}, ${time}`;
}

export const STATUS_LABEL: Record<ChildExamStatus, string> = {
  upcoming: 'Gələcək',
  new: 'Yeni',
  in_progress: 'Davam edir',
  pending_review: 'Yoxlanılır',
  graded: 'Qiymətləndirilib',
  expired: 'Vaxtı keçib',
};
