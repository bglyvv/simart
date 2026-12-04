/**
 * LESSON SERVICE — live lessons (backend/internal/lesson)
 * -------------------------------------------------------
 * A teacher teaches one of their classes with a shared whiteboard and voice.
 * Voice and board strokes go directly between browsers (lib/lessonRtc.ts);
 * this module talks to the server, which coordinates: presence, hands,
 * mic/pen permissions, the connection-setup messages ("signals"), a copy of
 * the board for students without a direct connection, and the saved board
 * pictures. The live state arrives by long-poll (`useLessonState`).
 */
import { useEffect, useRef, useState } from 'react';
import { fetchOrOffline, isOffline } from './net';
import { waitOrOnline } from './useOnline';
import type { Viewer } from './chatService';

export type { Viewer };

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface BoardRef {
  id: string;
  position: number;
}

export interface Lesson {
  id: string;
  title: string;
  classId: string;
  className: string;
  teacherName: string;
  startedAt: string;
  endedAt: string | null;
  live: boolean;
  boards: BoardRef[];
}

export interface Participant {
  childId: string;
  name: string;
  avatarEmoji: string;
  present: boolean;
  hand: boolean;
  mic: boolean;
  pen: boolean;
}

export interface Signal {
  seq: number;
  /** "teacher" or a child id */
  from: string;
  data: SignalData;
}

export type SignalData =
  | { type: 'offer'; sdp: string; offerId: string; epoch: string }
  | { type: 'answer'; sdp: string; offerId: string };

export interface LessonState {
  lesson: Lesson;
  version: number;
  ended: boolean;
  teacherOnline: boolean;
  /** Changes when the teacher's page reloads: students connect again. */
  teacherEpoch: string;
  participants: Participant[];
  boardVersion: number;
  /** The asking student (null for the teacher). */
  me: Participant | null;
  signals: Signal[];
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

function basePath(v: Viewer): string {
  return v.kind === 'teacher' ? '/api/lessons/teacher' : `/api/lessons/children/${v.id}`;
}

async function call(v: Viewer, path: string, init?: RequestInit): Promise<Response> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const response = await fetchOrOffline(new URL(basePath(v) + path, API_BASE_URL), {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${v.token}`, ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    const err = new Error(problem?.error ?? 'Əlaqə alınmadı.') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  return response;
}

async function request<T>(v: Viewer, path: string, init?: RequestInit): Promise<T> {
  const response = await call(v, path, init);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const iceServers = (v: Viewer) => request<IceServer[]>(v, '/ice');
export const listLessons = (v: Viewer) => request<Lesson[]>(v, '/lessons');
export const sendSignal = (v: Viewer, lessonId: string, to: string, data: SignalData) =>
  request<void>(v, `/lessons/${lessonId}/signal`, post({ to, data }));
export const fetchBoardCopy = (v: Viewer, lessonId: string) =>
  request<{ version: number; board: unknown }>(v, `/lessons/${lessonId}/board`);

// teacher
export const startLesson = (v: Viewer, classId: string, title: string) =>
  request<Lesson>(v, '/lessons', post({ classId, title }));
export const endLesson = (v: Viewer, lessonId: string) => request<void>(v, `/lessons/${lessonId}/end`, post({}));
export const setPermissions = (v: Viewer, lessonId: string, childId: string, mic: boolean, pen: boolean) =>
  request<void>(v, `/lessons/${lessonId}/participants/${childId}`, { method: 'PUT', body: JSON.stringify({ mic, pen }) });
export const putBoardCopy = (v: Viewer, lessonId: string, board: unknown) =>
  request<void>(v, `/lessons/${lessonId}/board`, { method: 'PUT', body: JSON.stringify(board) });
export const saveBoardImage = (v: Viewer, lessonId: string, png: Blob) =>
  request<BoardRef>(v, `/lessons/${lessonId}/boards`, { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } });

// student
export const raiseHand = (v: Viewer, lessonId: string, raised: boolean) =>
  request<void>(v, `/lessons/${lessonId}/hand`, post({ raised }));

/** A saved board picture as an object URL (the request needs the token, so
 *  a plain <img src> can't load it). Revoke it when done. */
export async function boardImageUrl(v: Viewer, lessonId: string, boardId: string): Promise<string> {
  const response = await call(v, `/lessons/${lessonId}/boards/${boardId}`);
  return URL.createObjectURL(await response.blob());
}

/** The live lesson state, kept current by long-polling. `onSignals` gets
 *  each batch of connection-setup messages exactly once. `epoch` (teacher
 *  only) identifies this page load. Stops once the lesson has ended. */
export function useLessonState(
  viewer: Viewer | null,
  lessonId: string | undefined,
  onSignals: (signals: Signal[]) => void,
  epoch?: string,
): { state: LessonState | null; connected: boolean; error: string } {
  const [state, setState] = useState<LessonState | null>(null);
  const [connected, setConnected] = useState(true);
  const [error, setError] = useState('');
  const onSignalsRef = useRef(onSignals);
  useEffect(() => {
    onSignalsRef.current = onSignals;
  }, [onSignals]);

  useEffect(() => {
    if (!viewer || !lessonId) return;
    const controller = new AbortController();
    (async () => {
      let after = -1;
      let seq = 0;
      while (!controller.signal.aborted) {
        try {
          const q = `v=${after}&s=${seq}${epoch ? `&epoch=${epoch}` : ''}`;
          const next = await request<LessonState>(viewer, `/lessons/${lessonId}/state?${q}`, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (next.signals.length) {
            seq = Math.max(seq, ...next.signals.map((s) => s.seq));
            onSignalsRef.current(next.signals);
          }
          after = next.version;
          setState(next);
          setConnected(true);
          if (next.ended) return;
        } catch (err) {
          if (controller.signal.aborted) return;
          const status = (err as { status?: number }).status;
          if (status === 401 || status === 403 || status === 404) {
            setError((err as Error).message);
            return;
          }
          if (isOffline(err)) setConnected(false);
          await waitOrOnline(2000, controller.signal);
        }
      }
    })();
    return () => controller.abort();
  }, [viewer, lessonId, epoch]);

  return { state, connected, error };
}

/** "45 dəq" / "1 saat 5 dəq" since the lesson started. */
export function formatDuration(fromIso: string, toIso?: string | null): string {
  const ms = (toIso ? new Date(toIso).getTime() : Date.now()) - new Date(fromIso).getTime();
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} dəq`;
  return `${Math.floor(min / 60)} saat ${min % 60} dəq`;
}
