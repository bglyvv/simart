/**
 * QUIZ SERVICE — live Kahoot-style quizzes (backend/internal/exam, the hub)
 * ------------------------------------------------------------------------
 * The host (admin/teacher) drives a session; players join with a PIN and a
 * nickname, no account — they get a secret token sent as X-Player-Token.
 * Updates arrive by long-polling: `?after=<version>` returns as soon as the
 * session changes (or after ~25 s with no change). `useLongPoll` keeps one
 * request open at a time while the component is mounted.
 */
import { useEffect, useRef, useState } from 'react';
import { sessionFetchOrOffline } from './adminSession';
import { isOffline } from './net';
import { waitOrOnline } from './useOnline';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

async function request<T>(path: string, init?: RequestInit & { token?: string; playerToken?: string }): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  if (init?.playerToken) headers['X-Player-Token'] = init.playerToken;
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), { ...init, headers });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    const err = new Error(problem?.error ?? 'Əlaqə alınmadı.') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** intro: a double-points question is being announced (the bomb), its timer starts after. */
export type QuizPhase = 'lobby' | 'intro' | 'question' | 'reveal' | 'ended';

export interface LiveQuestion {
  text: string;
  type: 'single' | 'multiple';
  timeLimitSeconds: number;
  options: { id: string; text: string; correct?: boolean }[];
  /** A correct answer scores twice. */
  doublePoints: boolean;
}

export interface RankRow {
  nickname: string;
  score: number;
  rank: number;
}

export interface HostView {
  sessionId: string;
  pin: string;
  title: string;
  phase: QuizPhase;
  version: number;
  questionIndex: number;
  questionCount: number;
  question: LiveQuestion | null;
  remainingMs: number;
  answeredCount: number;
  playerCount: number;
  players: string[];
  distribution: number[];
  leaderboard: RankRow[];
  /** The quiz keeps answers and points hidden at this point. */
  resultsHidden: boolean;
  /** Ended with hidden results: the host may declare them. */
  canRelease: boolean;
  review: { text: string; options: { id: string; text: string; correct?: boolean }[]; distribution: number[] }[];
  /** The next question starts by itself in nextInMs (during the reveal). */
  autoAdvance: boolean;
  nextInMs: number;
}

export interface PlayerView {
  phase: QuizPhase;
  version: number;
  title: string;
  nickname: string;
  score: number;
  rank: number;
  playerCount: number;
  questionIndex: number;
  questionCount: number;
  question: LiveQuestion | null;
  remainingMs: number;
  answered: boolean;
  lastCorrect: boolean;
  lastPoints: number;
  correctOptionIds: string[];
  leaderboard: RankRow[];
  /** Answers, points, score and rank are withheld at this point. */
  resultsHidden: boolean;
  review: {
    text: string;
    options: { id: string; text: string; correct?: boolean }[];
    yourOptionIds: string[];
    yourCorrect: boolean;
    yourPoints: number;
  }[];
  autoAdvance: boolean;
  nextInMs: number;
}

export interface PastSession {
  sessionId: string;
  examTitle: string;
  startedAt: string;
  endedAt: string | null;
  playerCount: number;
  podium: RankRow[];
}

// host
export const createSession = (examId: string, token: string) =>
  request<{ sessionId: string; pin: string }>('/api/quiz/sessions', {
    method: 'POST',
    token,
    body: JSON.stringify({ examId }),
  });
export const pastSessions = (token: string) => request<PastSession[]>('/api/quiz/sessions', { token });
export const hostAction = (sessionId: string, action: 'start' | 'reveal' | 'next' | 'end' | 'release', token: string) =>
  request<void>(`/api/quiz/sessions/${sessionId}/${action}`, { method: 'POST', token });
export const hostState = (sessionId: string, after: number, token: string, signal?: AbortSignal) =>
  request<HostView>(`/api/quiz/sessions/${sessionId}/state?after=${after}`, { token, signal });

// players
export const checkPin = (pin: string) => request<{ title: string }>(`/api/quiz/join/${encodeURIComponent(pin)}`);
export const joinQuiz = (pin: string, nickname: string) =>
  request<{ token: string; title: string }>(`/api/quiz/join/${encodeURIComponent(pin)}`, {
    method: 'POST',
    body: JSON.stringify({ nickname }),
  });
export const playerState = (playerToken: string, after: number, signal?: AbortSignal) =>
  request<PlayerView>(`/api/quiz/play/state?after=${after}`, { playerToken, signal });
export const playerAnswer = (playerToken: string, optionIds: string[]) =>
  request<void>('/api/quiz/play/answer', { method: 'POST', playerToken, body: JSON.stringify({ optionIds }) });

/**
 * Keeps the latest state of a long-polled resource. `poll(after, signal)`
 * must resolve with an object carrying `version`. A 404 stops the loop and is
 * reported as `gone` (the session or player no longer exists).
 */
export function useLongPoll<T extends { version: number }>(
  key: string | null,
  poll: (after: number, signal: AbortSignal) => Promise<T>,
): { state: T | null; gone: boolean; receivedAt: number; connected: boolean } {
  const [state, setState] = useState<T | null>(null);
  const [gone, setGone] = useState(false);
  const [connected, setConnected] = useState(true);
  const [receivedAt, setReceivedAt] = useState(0);
  const pollRef = useRef(poll);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let after = -1;
    (async () => {
      while (!controller.signal.aborted) {
        try {
          const next = await pollRef.current(after, controller.signal);
          after = next.version;
          setState(next);
          setReceivedAt(Date.now());
          setConnected(true);
        } catch (err) {
          if (controller.signal.aborted) return;
          if ((err as { status?: number }).status === 404) {
            setGone(true);
            return;
          }
          if (isOffline(err)) setConnected(false);
          // Retry in 2 s, or at once when the browser says it's back online.
          await waitOrOnline(2000, controller.signal);
        }
      }
    })();
    return () => controller.abort();
  }, [key]);

  return { state, gone, receivedAt, connected };
}

/** Answer tile colours (the same order on the host screen and phones). */
export const OPTION_COLORS = ['bg-[#e21b3c]', 'bg-[#1368ce]', 'bg-[#d89e00]', 'bg-[#26890c]', 'bg-[#864cbf]', 'bg-[#0aa3a3]'];
export const OPTION_SHAPES = ['▲', '◆', '●', '■', '★', '⬟'];

/** "3-cü", "6-cı", "10-cu": the ordinal suffix follows the last spoken
 *  word's vowel (enough for ranks up to 100). */
export function ordinalAz(n: number): string {
  const units = ['', 'ci', 'ci', 'cü', 'cü', 'ci', 'cı', 'ci', 'ci', 'cu'];
  const tens = ['', 'cu', 'ci', 'cu', 'cı', 'ci', 'cı', 'ci', 'ci', 'cı'];
  let suffix: string;
  if (n % 100 === 0 && n > 0) suffix = 'cü';
  else if (n % 10 !== 0) suffix = units[n % 10];
  else suffix = tens[Math.floor(n / 10) % 10];
  return `${n}-${suffix}`;
}
