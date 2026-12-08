/**
 * Daily, adaptive mini-games.
 *
 * - **Daily:** each game builds its content from a seed (`dailySeed`): the
 *   local date, the child, the game, the level and how many times the game
 *   was already played today. So every day brings a new set, and every replay
 *   the same day is a fresh variant (nothing to memorise).
 * - **Adaptive:** every game has three levels. A child's level in a game
 *   follows their recent results there (`computeLevel`, the same rules as the
 *   backend's computeLevel in internal/family/game_levels.go): two results in
 *   a row at 85%+ move up a level, two in a row under 50% move down. Harder
 *   levels earn more XP (`levelMultiplier`).
 */
import { todayIso } from './dob';

export type Difficulty = 'easy' | 'medium' | 'hard';

export const LEVELS: Difficulty[] = ['easy', 'medium', 'hard'];

export const LEVEL_LABEL: Record<Difficulty, string> = { easy: 'Asan', medium: 'Orta', hard: 'Çətin' };

export const LEVEL_STYLE: Record<Difficulty, string> = {
  easy: 'bg-[#e7f6ec] text-[#1f7a3d]',
  medium: 'bg-[#fff4dc] text-[#8a6100]',
  hard: 'bg-[#fde8e8] text-[#b42318]',
};

export const LEVEL_UP_SCORE = 85;
export const LEVEL_DOWN_SCORE = 50;
const LEVEL_RUN = 2;

export interface GameLevel {
  difficulty: Difficulty;
  /** Consecutive results at this level scoring 85%+ (2 moves up). */
  goodRun: number;
  /** Consecutive results at this level under 50% (2 moves down). */
  badRun: number;
  plays: number;
}

export const START_LEVEL: GameLevel = { difficulty: 'easy', goodRun: 0, badRun: 0, plays: 0 };

/** Replays results (oldest first) and returns where the child stands. A
 *  result without a difficulty (from before levels) counts at the current level. */
export function computeLevel(oldestFirst: { score: number; difficulty?: string | null }[]): GameLevel {
  const lv: GameLevel = { ...START_LEVEL };
  for (const p of oldestFirst) {
    const d = p.difficulty as Difficulty | undefined;
    if (d && LEVELS.includes(d) && d !== lv.difficulty) {
      lv.difficulty = d;
      lv.goodRun = 0;
      lv.badRun = 0;
    }
    if (p.score >= LEVEL_UP_SCORE) {
      lv.goodRun += 1;
      lv.badRun = 0;
    } else if (p.score < LEVEL_DOWN_SCORE) {
      lv.badRun += 1;
      lv.goodRun = 0;
    } else {
      lv.goodRun = 0;
      lv.badRun = 0;
    }
    const i = LEVELS.indexOf(lv.difficulty);
    if (lv.goodRun >= LEVEL_RUN && i < LEVELS.length - 1) {
      lv.difficulty = LEVELS[i + 1];
      lv.goodRun = 0;
      lv.badRun = 0;
    } else if (lv.badRun >= LEVEL_RUN && i > 0) {
      lv.difficulty = LEVELS[i - 1];
      lv.goodRun = 0;
      lv.badRun = 0;
    }
    lv.plays += 1;
  }
  return lv;
}

export function levelMultiplier(d: Difficulty | null | undefined): number {
  return d === 'hard' ? 1.5 : d === 'medium' ? 1.25 : 1;
}

/** The base game XP (5 + score/5, 5..25), scaled by the level. */
export function gameXpAt(score: number, d: Difficulty | null | undefined): number {
  const base = Math.min(25, Math.max(5, Math.round(5 + score / 5)));
  return Math.round(base * levelMultiplier(d));
}

/** A short line about what moves the level next. */
export function levelHint(lv: GameLevel): string {
  if (lv.difficulty !== 'hard' && lv.goodRun === 1) return 'Bir dəfə də 85%+ topla, səviyyən qalxacaq';
  if (lv.difficulty !== 'easy' && lv.badRun === 1) return 'Diqqətli ol: daha bir zəif nəticə səviyyəni endirər';
  if (lv.difficulty === 'hard') return 'Ən yüksək səviyyədəsən';
  return 'Ard-arda iki dəfə 85%+ topla, səviyyən qalxsın';
}

// ------------------------------------------------------------ seeded randomness

/** A 32-bit hash of a string (FNV-1a). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface Rng {
  /** 0 <= x < 1 */
  next(): number;
  /** an integer in [min, max] */
  int(min: number, max: number): number;
  pick<T>(list: readonly T[]): T;
  shuffle<T>(list: readonly T[]): T[];
}

/** A small deterministic generator (mulberry32) seeded from a string. */
export function makeRng(seed: string): Rng {
  let a = hash(seed);
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    shuffle: (list) => {
      const arr = [...list];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    },
  };
  return rng;
}

/** The seed for a game round: today's date, the child, the game, the level
 *  and the replay number. */
export function dailySeed(childKey: string, gameId: string, difficulty: Difficulty, replay: number, date = todayIso()): string {
  return `${date}|${childKey}|${gameId}|${difficulty}|${replay}`;
}

/** Today's featured game: rotates through the catalog by date. */
export function gameOfTheDay<T>(catalog: readonly T[], date = todayIso()): T {
  return catalog[hash(`featured|${date}`) % catalog.length];
}

/** True when the timestamp (ms or ISO) falls on today's local date. */
export function isToday(at: number | string): boolean {
  const d = new Date(at);
  const t = new Date();
  return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
}

/** Props every game takes. */
export interface GameProps {
  onFinish: (score: number) => void;
  difficulty: Difficulty;
  /** Builds the round's content (see dailySeed). */
  seed: string;
}
