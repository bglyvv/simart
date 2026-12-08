/**
 * GAMES SERVICE — backed by the real SimartBackend.Api
 * -------------------------------------------------------
 * `POST /api/games/children/{childId}/plays` (GamesPage.tsx calls this when a
 * mini-game finishes) and `GET /api/games/children/{childId}/plays` (reads
 * real play history back, instead of GamesPage's old local-only
 * `gameHistory`). The six-game catalog itself (title/icon/axis per game) is
 * still a static frontend constant (`GAME_CATALOG` in useAppStore.ts) — the
 * backend only needs the matching slug to resolve which seeded `Game` row a
 * play belongs to. See backend/README.md's "Mini-games" section.
 */
import type { Difficulty, GameLevel } from './gameDaily';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface GamePlay {
  id: string;
  /** The real game slug — GAME_CATALOG's id (e.g. "memory"), never the
   * backend's internal Game.Id. */
  gameId: string;
  axis: 'attention' | 'logic' | 'memory' | 'reaction' | 'creativity';
  score: number;
  /** The real, server-computed amount (GameXpAward) — never trust a
   * client-side guess for what was actually credited. */
  xpAwarded: number;
  playedAt: string;
  /** The level the play counted at ("" for plays from before levels). */
  difficulty: Difficulty | '';
  /** The child's level in this game after this play (recording only). */
  level?: GameLevel;
  /** Seconds from opening the game to completing it (null for plays from
   *  before game time). */
  durationSeconds: number | null;
}

/** A game opened today and not completed yet: its clock is running. */
export interface GameSession {
  id: string;
  gameId: string;
  difficulty: Difficulty;
  startedAt: string;
  /** Measured on the server, so the device clock doesn't matter. */
  elapsedSeconds: number;
  resumed: boolean;
}

/** Opens a game: starts its clock (or resumes today's open session). 409 when
 *  the game was already completed today. */
export function startGameSession(childId: string, gameId: string, token: string): Promise<GameSession> {
  return requestJson<GameSession>(`/api/games/children/${childId}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ gameId }),
  });
}

/** Games opened today and not completed yet. */
export function fetchOpenGameSessions(childId: string, token: string): Promise<GameSession[]> {
  return requestJson<GameSession[]>(`/api/games/children/${childId}/sessions`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** A failed call, with its HTTP status (409 = this game was already played today). */
export class GameApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<TResult>(path: string, init?: RequestInit): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new GameApiError(response.status, problem?.error ?? `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as TResult;
}

export function recordGamePlay(
  childId: string,
  gameId: string,
  score: number,
  difficulty: Difficulty,
  token: string,
  sessionId: string | null = null,
): Promise<GamePlay> {
  return requestJson<GamePlay>(`/api/games/children/${childId}/plays`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ gameId, score, difficulty, sessionId }),
  });
}

/** The child's level in every game, keyed by game slug (worked out on the
 *  server from their recent results). */
export function fetchGameLevels(childId: string, token: string): Promise<Record<string, GameLevel>> {
  return requestJson<Record<string, GameLevel>>(`/api/games/children/${childId}/levels`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function fetchGamePlays(childId: string, token: string, limit = 30): Promise<GamePlay[]> {
  return requestJson<GamePlay[]>(`/api/games/children/${childId}/plays?limit=${limit}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}
