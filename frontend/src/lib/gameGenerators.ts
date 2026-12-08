/**
 * Content generators for the six mini-games. Each takes the round's seed
 * (see dailySeed in gameDaily.ts) and the level, and returns everything the
 * game needs, deterministically: the same seed always gives the same round.
 * Kept apart from the components so they can be checked in bulk.
 */
import { makeRng, type Difficulty, type Rng } from './gameDaily';
import content from '../data/gameContent.json';

const range = <T,>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

// ------------------------------------------------------------ memory

export const MEMORY_LEVELS: Record<Difficulty, { pairs: number; cols: string; penalty: number }> = {
  easy: { pairs: 6, cols: 'grid-cols-4', penalty: 6 },
  medium: { pairs: 8, cols: 'grid-cols-4', penalty: 5 },
  hard: { pairs: 10, cols: 'grid-cols-5', penalty: 4 },
};

/** A themed deck: the seed picks the theme, the pictures and the layout. */
export function buildMemory(seed: string, difficulty: Difficulty) {
  const rng = makeRng(seed);
  const theme = rng.pick(content.memory);
  const icons = rng.shuffle(theme.icons).slice(0, MEMORY_LEVELS[difficulty].pairs);
  return { theme: theme.name, deck: rng.shuffle([...icons, ...icons]).map((icon, id) => ({ id, icon })) };
}

// ------------------------------------------------------------ sudoku

export const SUDOKU_LEVELS: Record<Difficulty, { n: number; boxR: number; boxC: number; blanks: number }> = {
  easy: { n: 4, boxR: 2, boxC: 2, blanks: 6 },
  medium: { n: 4, boxR: 2, boxC: 2, blanks: 9 },
  hard: { n: 6, boxR: 2, boxC: 3, blanks: 16 },
};

/** A random valid solution: the standard pattern, then digits relabelled and
 *  rows/columns shuffled within their bands and stacks (all keep it valid). */
function makeSolution(rng: Rng, n: number, boxR: number, boxC: number): number[][] {
  const pattern = (r: number, c: number) => (boxC * (r % boxR) + Math.floor(r / boxR) + c) % n;
  const digits = rng.shuffle(range(n, (i) => i + 1));
  const rows = rng.shuffle(range(n / boxR, (i) => i)).flatMap((b) => rng.shuffle(range(boxR, (i) => b * boxR + i)));
  const cols = rng.shuffle(range(n / boxC, (i) => i)).flatMap((s) => rng.shuffle(range(boxC, (i) => s * boxC + i)));
  return rows.map((r) => cols.map((c) => digits[pattern(r, c)]));
}

/** A puzzle: the solution (values 1..n), which cells are empty, and the
 *  symbols shown for 1..n (digits, fruits, animals, colours or shapes). */
export function buildSudoku(seed: string, difficulty: Difficulty) {
  const { n, boxR, boxC, blanks } = SUDOKU_LEVELS[difficulty];
  const rng = makeRng(seed);
  const solution = makeSolution(rng, n, boxR, boxC);
  const blank = new Set(rng.shuffle(range(n * n, (i) => i)).slice(0, blanks));
  const set = rng.pick(content.sudokuSymbols);
  return { n, boxR, boxC, solution, blank, symbolSet: set.name, symbols: set.symbols.slice(0, n) };
}

/** Whether a full grid follows the rules (any valid filling counts). */
export function isValidSudoku(grid: (number | null)[][], n: number, boxR: number, boxC: number): boolean {
  const ok = (vals: (number | null)[]) => vals.every((v) => v !== null) && new Set(vals).size === n;
  for (let i = 0; i < n; i++) {
    if (!ok(grid[i]) || !ok(grid.map((row) => row[i]))) return false;
  }
  for (let br = 0; br < n; br += boxR) {
    for (let bc = 0; bc < n; bc += boxC) {
      const box: (number | null)[] = [];
      for (let r = br; r < br + boxR; r++) for (let c = bc; c < bc + boxC; c++) box.push(grid[r][c]);
      if (!ok(box)) return false;
    }
  }
  return true;
}

// ------------------------------------------------------------ sequences

export interface SequenceRound {
  prompt: string[];
  answer: string;
  options: string[];
  /** The rule's kind, for checking variety. */
  kind: string;
}

const SHAPES = ['🔺', '🔵', '🟢', '🟡', '🟥', '⭐', '🟣', '🔶'];
const LETTERS = [...content.alphabet];

function numberOptions(rng: Rng, answer: number): string[] {
  const near = new Set<number>();
  const spread = Math.max(1, Math.round(Math.abs(answer) / 10));
  for (const d of rng.shuffle([-3, -2, -1, 1, 2, 3, 4, 5, -4, 10, -10].map((x) => x * (Math.abs(x) >= 4 ? spread : 1)))) {
    if (near.size === 3) break;
    if (answer + d >= 0 && answer + d !== answer) near.add(answer + d);
  }
  return rng.shuffle([String(answer), ...[...near].map(String)]);
}

function numberRound(rng: Rng, kind: string, terms: number[]): SequenceRound {
  const answer = terms[terms.length - 1];
  return { kind, prompt: [...terms.slice(0, -1).map(String), '?'], answer: String(answer), options: numberOptions(rng, answer) };
}

/** A repeating unit (e.g. AB, ABB, ABC) shown with the last one missing. */
function shapeRound(rng: Rng, kind: string, unitPattern: number[], length: number): SequenceRound {
  const distinct = Math.max(...unitPattern) + 1;
  const pool = rng.shuffle(SHAPES).slice(0, distinct);
  const seq = range(length, (i) => pool[unitPattern[i % unitPattern.length]]);
  const answer = seq[length - 1];
  const distractors = [...pool.filter((s) => s !== answer), ...rng.shuffle(SHAPES.filter((s) => !pool.includes(s)))].slice(0, 3);
  return { kind, prompt: [...seq.slice(0, -1), '?'], answer, options: rng.shuffle([answer, ...distractors]) };
}

/** Letters of the Azerbaijani alphabet, `step` apart. */
function letterRound(rng: Rng, kind: string, step: number, length: number): SequenceRound {
  const start = rng.int(0, LETTERS.length - 1 - step * (length - 1));
  const seq = range(length, (i) => LETTERS[start + i * step]);
  const answerIdx = start + (length - 1) * step;
  const near = rng
    .shuffle([-2, -1, 1, 2, step + 1, -step].map((d) => answerIdx + d))
    .filter((i, k, a) => i >= 0 && i < LETTERS.length && i !== answerIdx && a.indexOf(i) === k)
    .slice(0, 3);
  // near the ends of the alphabet there may be too few neighbours
  for (const i of rng.shuffle(range(LETTERS.length, (x) => x))) {
    if (near.length === 3) break;
    if (i !== answerIdx && !near.includes(i)) near.push(i);
  }
  return { kind, prompt: [...seq.slice(0, -1), '?'], answer: seq[length - 1], options: rng.shuffle([seq[length - 1], ...near.map((i) => LETTERS[i])]) };
}

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];

const SEQUENCE_MAKERS: Record<Difficulty, ((rng: Rng) => SequenceRound)[]> = {
  easy: [
    (rng) => {
      const step = rng.int(1, 5);
      const start = rng.int(1, 10);
      return numberRound(rng, 'count-up', range(5, (i) => start + i * step));
    },
    (rng) => {
      const step = rng.int(1, 5);
      const start = step * rng.int(6, 10);
      return numberRound(rng, 'count-down', range(5, (i) => start - i * step));
    },
    (rng) => shapeRound(rng, 'shapes-AB', [0, 1], 5),
    (rng) => shapeRound(rng, 'shapes-ABB', [0, 1, 1], 6),
    (rng) => shapeRound(rng, 'shapes-AAB', [0, 0, 1], 6),
    (rng) => letterRound(rng, 'letters-1', 1, 5),
  ],
  medium: [
    (rng) => {
      const step = rng.int(3, 12);
      const start = rng.int(2, 20);
      return numberRound(rng, 'big-steps', range(5, (i) => start + i * step));
    },
    (rng) => {
      const start = rng.int(1, 5);
      return numberRound(rng, 'doubling', range(5, (i) => start * 2 ** i));
    },
    (rng) => {
      const k = rng.int(1, 5);
      return numberRound(rng, 'halving', range(5, (i) => k * 2 ** (4 - i)));
    },
    (rng) => {
      const start = rng.int(1, 10);
      return numberRound(rng, 'growing-steps', range(5, (i) => start + (i * (i + 1)) / 2));
    },
    (rng) => {
      const a = rng.int(1, 9);
      return numberRound(rng, 'times-ten', range(4, (i) => a * 10 ** i));
    },
    (rng) => shapeRound(rng, 'shapes-ABC', [0, 1, 2], 6),
    (rng) => shapeRound(rng, 'shapes-AABB', [0, 0, 1, 1], 7),
    (rng) => letterRound(rng, 'letters-2', 2, 5),
  ],
  hard: [
    (rng) => {
      const start = rng.int(1, 3);
      return numberRound(rng, 'tripling', range(5, (i) => start * 3 ** i));
    },
    (rng) => {
      const off = rng.int(1, 4);
      return numberRound(rng, 'squares', range(5, (i) => (i + off) ** 2));
    },
    (rng) => {
      const off = rng.int(1, 2);
      return numberRound(rng, 'cubes', range(5, (i) => (i + off) ** 3));
    },
    (rng) => {
      const a = rng.int(1, 4);
      const t = [a, rng.int(a, a + 4)];
      while (t.length < 6) t.push(t[t.length - 1] + t[t.length - 2]);
      return numberRound(rng, 'fibonacci', t);
    },
    (rng) => {
      const up = rng.int(3, 7);
      const down = rng.int(1, up - 1);
      const t = [rng.int(2, 10)];
      for (let i = 1; i < 6; i++) t.push(t[i - 1] + (i % 2 ? up : -down));
      return numberRound(rng, 'up-down', t);
    },
    (rng) => {
      const start = rng.int(0, PRIMES.length - 6);
      return numberRound(rng, 'primes', PRIMES.slice(start, start + 6));
    },
    (rng) => {
      // two sequences woven together: 1, 10, 2, 20, 3, ?
      const a = rng.int(1, 5);
      const da = rng.int(1, 3);
      const b = rng.int(2, 9) * 10;
      const db = rng.pick([5, 10, 20]);
      return numberRound(rng, 'interleaved', range(6, (i) => (i % 2 ? b + ((i - 1) / 2) * db : a + (i / 2) * da)));
    },
    (rng) => {
      // the steps double: +1, +2, +4, +8, +16
      const s = rng.int(1, 9);
      return numberRound(rng, 'doubling-steps', range(6, (i) => s + 2 ** i - 1));
    },
    (rng) => shapeRound(rng, 'shapes-ABCD', [0, 1, 2, 3], 7),
    (rng) => letterRound(rng, 'letters-3', 3, 5),
  ],
};

export const SEQUENCE_KINDS = Object.fromEntries(
  Object.entries(SEQUENCE_MAKERS).map(([level, makers]) => [level, makers.length]),
) as Record<Difficulty, number>;

const SEQUENCE_ROUNDS: Record<Difficulty, number> = { easy: 5, medium: 6, hard: 7 };

/** A game's rounds: random rule kinds (no kind twice in a row when avoidable). */
export function buildSequence(seed: string, difficulty: Difficulty): SequenceRound[] {
  const rng = makeRng(seed);
  const makers = rng.shuffle(SEQUENCE_MAKERS[difficulty]);
  return range(SEQUENCE_ROUNDS[difficulty], (i) => makers[i % makers.length](rng));
}

// ------------------------------------------------------------ colours

export const COLOR_LEVELS: Record<Difficulty, { colors: number; maxLevel: number; step: number; reverseChance: number }> = {
  easy: { colors: 4, maxLevel: 5, step: 800, reverseChance: 0 },
  medium: { colors: 4, maxLevel: 7, step: 650, reverseChance: 0.3 },
  hard: { colors: 6, maxLevel: 8, step: 520, reverseChance: 0.5 },
};

/** The whole colour sequence, and whether this round is played in reverse
 *  (repeat the colours from last to first). */
export function buildColors(seed: string, difficulty: Difficulty) {
  const level = COLOR_LEVELS[difficulty];
  const rng = makeRng(seed);
  const sequence = range(level.maxLevel, () => rng.int(0, level.colors - 1));
  return { sequence, reverse: rng.next() < level.reverseChance };
}

// ------------------------------------------------------------ words

export const WORD_DECOYS: Record<Difficulty, number> = { easy: 0, medium: 1, hard: 2 };
const WORD_ROUNDS = 5;

export function buildWords(seed: string, difficulty: Difficulty) {
  const rng = makeRng(seed);
  return rng
    .shuffle(content.words[difficulty])
    .slice(0, WORD_ROUNDS)
    .map((w) => {
      const letters = [...w.word];
      const decoys = rng.shuffle(LETTERS.filter((a) => !letters.includes(a))).slice(0, WORD_DECOYS[difficulty]);
      return { ...w, letters, tiles: rng.shuffle([...letters, ...decoys]) };
    });
}

// ------------------------------------------------------------ tangram

export type TangramShape = 'triangle' | 'square' | 'parallelogram' | 'rectangle' | 'circle' | 'semicircle';
export type TangramPiece = { shape: TangramShape; rotate: number; color: string };

const TANGRAM_SHAPES: TangramShape[] = ['triangle', 'square', 'parallelogram', 'rectangle', 'circle', 'semicircle'];
const TANGRAM_COLORS = ['#ff8787', '#f5b83d', '#2dd4bf', '#4a90e8', '#a259ff', '#22c55e'];

export const TANGRAM_LEVELS: Record<Difficulty, { options: number; rounds: number; nearMiss: boolean }> = {
  easy: { options: 3, rounds: 4, nearMiss: false },
  medium: { options: 3, rounds: 5, nearMiss: true },
  hard: { options: 4, rounds: 6, nearMiss: true },
};

export const tangramSignature = (pieces: { shape: string; rotate: number }[]) =>
  pieces
    .map((p) => `${p.shape}:${p.rotate}`)
    .sort()
    .join('|');

export function buildTangram(seed: string, difficulty: Difficulty) {
  const rng = makeRng(seed);
  const level = TANGRAM_LEVELS[difficulty];
  return rng
    .shuffle(content.tangram)
    .slice(0, level.rounds)
    .map((r) => {
      const right = r.pieces;
      const seen = new Set([tangramSignature(right)]);
      const wrong: { shape: string; rotate: number }[][] = [];
      if (level.nearMiss) {
        // the right shapes with one swapped for another: the tempting answer
        const at = rng.int(0, right.length - 1);
        const other = rng.pick(TANGRAM_SHAPES.filter((s) => s !== right[at].shape));
        const near = right.map((p, i) => (i === at ? { shape: other, rotate: p.rotate } : p));
        if (!seen.has(tangramSignature(near))) {
          seen.add(tangramSignature(near));
          wrong.push(near);
        }
      }
      while (wrong.length < level.options - 1) {
        const random = range(rng.int(2, 3), () => ({ shape: rng.pick(TANGRAM_SHAPES), rotate: rng.pick([0, 0, 90, 180]) }));
        if (seen.has(tangramSignature(random))) continue;
        seen.add(tangramSignature(random));
        wrong.push(random);
      }
      const options = rng.shuffle([right, ...wrong]);
      const color = (ps: { shape: string; rotate: number }[]): TangramPiece[] =>
        ps.map((p) => ({ shape: p.shape as TangramShape, rotate: p.rotate, color: rng.pick(TANGRAM_COLORS) }));
      return { label: r.label, emoji: r.emoji, options: options.map(color), correct: options.indexOf(right) };
    });
}

/** How much content there is (for the docs and checks). */
export const CONTENT_SIZE = {
  words: { easy: content.words.easy.length, medium: content.words.medium.length, hard: content.words.hard.length },
  tangramPictures: content.tangram.length,
  memoryThemes: content.memory.length,
  memoryPictures: content.memory.reduce((n, t) => n + t.icons.length, 0),
  sudokuSymbolSets: content.sudokuSymbols.length,
  sequenceKinds: SEQUENCE_KINDS,
};
