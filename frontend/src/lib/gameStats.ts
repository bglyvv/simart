/**
 * Statistics over a child's mini-game plays, shared by the Oyunlar page
 * (weekly achievements + skill map) and the parent dashboard (the radar
 * "web" chart, strongest/weakest skill, recent results).
 *
 * Works on one shape, `PlayRecord`, built either from the backend's play
 * history (a backend-synced child) or from the local `gameHistory` (a
 * local-only child), so both kinds of child get the same numbers.
 *
 * **Skill score:** a play's score is weighted by its level, so 90% on Çətin
 * counts for more than 90% on Asan: Asan ×0.7, Orta ×0.85, Çətin ×1. A
 * perfect Çətin game is 100. Plays from before levels existed count as Asan.
 */
import { useEffect, useMemo, useState } from 'react';
import { fetchGamePlays, type GamePlay } from './gamesService';
import { gameXpAt, type Difficulty } from './gameDaily';
import { EMPTY_ARRAY, GAME_CATALOG, type ChildProfile, type GameResult, type ParentProfile } from '../store/useAppStore';

export interface PlayRecord {
  gameId: string;
  score: number;
  playedAt: number;
  difficulty: Difficulty | null;
  xp: number;
  /** Seconds from opening the game to completing it, when known. */
  durationSeconds: number | null;
}

export type SkillKey = 'memory' | 'logic' | 'attention' | 'spatial' | 'language';

/** The five skills on the radar, and which games train each one. */
export const SKILLS: { key: SkillKey; label: string; games: string[] }[] = [
  { key: 'memory', label: 'Yaddaş', games: ['memory'] },
  { key: 'logic', label: 'Məntiq', games: ['sudoku', 'sequence'] },
  { key: 'attention', label: 'Diqqət', games: ['colors'] },
  { key: 'spatial', label: 'Məkan təfəkkürü', games: ['tangram'] },
  { key: 'language', label: 'Dil', games: ['words'] },
];

const LEVEL_WEIGHT: Record<Difficulty, number> = { easy: 0.7, medium: 0.85, hard: 1 };

export const DAY_MS = 24 * 60 * 60 * 1000;

export function fromBackend(plays: readonly GamePlay[]): PlayRecord[] {
  return plays.map((p) => ({
    gameId: p.gameId,
    score: p.score,
    playedAt: new Date(p.playedAt).getTime(),
    difficulty: p.difficulty || null,
    xp: p.xpAwarded,
    durationSeconds: p.durationSeconds ?? null,
  }));
}

export function fromLocal(history: readonly GameResult[]): PlayRecord[] {
  return history.map((h) => ({
    gameId: h.gameId,
    score: h.score,
    playedAt: h.playedAt,
    difficulty: h.difficulty ?? null,
    xp: gameXpAt(h.score, h.difficulty),
    durationSeconds: h.durationSeconds ?? null,
  }));
}

/** Plays in [from, to). */
export function inWindow(records: readonly PlayRecord[], from: number, to: number): PlayRecord[] {
  return records.filter((r) => r.playedAt >= from && r.playedAt < to);
}

function weighted(r: PlayRecord): number {
  return r.score * LEVEL_WEIGHT[r.difficulty ?? 'easy'];
}

export interface SkillScore {
  key: SkillKey;
  label: string;
  /** 0..100, or null when no game for this skill was played in the window. */
  value: number | null;
  plays: number;
}

export function skillScores(records: readonly PlayRecord[]): SkillScore[] {
  return SKILLS.map((s) => {
    const plays = records.filter((r) => s.games.includes(r.gameId));
    const value = plays.length ? Math.round(plays.reduce((a, r) => a + weighted(r), 0) / plays.length) : null;
    return { key: s.key, label: s.label, value, plays: plays.length };
  });
}

/** The highest and lowest measured skill (null when nothing was measured). */
export function strongestWeakest(scores: readonly SkillScore[]) {
  const measured = scores.filter((s) => s.value !== null);
  if (!measured.length) return { strongest: null, weakest: null };
  const sorted = [...measured].sort((a, b) => b.value! - a.value!);
  const strongest = sorted[0];
  const weakest = sorted.length > 1 ? sorted[sorted.length - 1] : null;
  return { strongest, weakest };
}

/** Game titles that train a skill, e.g. "Sudoku for Kids və Puzzle Logic". */
export function gamesForSkill(key: SkillKey): string {
  const titles = (SKILLS.find((s) => s.key === key)?.games ?? []).map((id) => GAME_CATALOG.find((g) => g.id === id)?.title ?? id);
  return titles.join(' və ');
}

function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Distinct days with at least one play. */
export function activeDays(records: readonly PlayRecord[]): number {
  return new Set(records.map((r) => dayKey(r.playedAt))).size;
}

/** Consecutive days with a play, counting back from today. A streak is still
 *  alive if today has no play yet but yesterday did. */
export function playStreak(records: readonly PlayRecord[], now: number): number {
  const days = new Set(records.map((r) => dayKey(r.playedAt)));
  const d = new Date(now);
  if (!days.has(dayKey(d.getTime()))) d.setDate(d.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(d.getTime()))) {
    streak += 1;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

export function averageScore(records: readonly PlayRecord[]): number | null {
  return records.length ? Math.round(records.reduce((a, r) => a + r.score, 0) / records.length) : null;
}

/** A child's plays, newest first: the backend history for a synced child,
 *  the local history otherwise. `loading` is true until the first fetch. */
export function useChildPlays(child: ChildProfile | null | undefined, parent: ParentProfile | null, limit = 500) {
  const backend = !!(parent?.familyId && parent.token && child?.childId);
  const [remote, setRemote] = useState<{ key: string; records: PlayRecord[] } | null>(null);
  const key = backend ? `${child!.childId}:${limit}` : '';
  const history = child?.gameHistory ?? EMPTY_ARRAY;
  const local = useMemo(() => fromLocal(history), [history]);

  useEffect(() => {
    if (!backend || !child?.childId || !parent?.token) return;
    let cancelled = false;
    fetchGamePlays(child.childId, parent.token, limit)
      .then((plays) => {
        if (!cancelled) setRemote({ key: `${child.childId}:${limit}`, records: fromBackend(plays) });
      })
      .catch((err) => {
        console.error('Oyun tarixçəsi yüklənmədi:', err);
        if (!cancelled) setRemote({ key: `${child.childId}:${limit}`, records: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [backend, child?.childId, parent?.token, limit]);

  if (!backend) return { records: local, loading: false };
  if (remote?.key !== key) return { records: EMPTY_ARRAY as readonly PlayRecord[], loading: true };
  return { records: remote.records, loading: false };
}
