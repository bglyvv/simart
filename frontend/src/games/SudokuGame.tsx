import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Check } from 'lucide-react';
import type { GameProps } from '../lib/gameDaily';
import { buildSudoku, isValidSudoku } from '../lib/gameGenerators';

/** A kids' sudoku generated from the day's seed, played with digits or
 *  pictures (fruit, animals, colours, shapes); harder levels have more empty
 *  cells, and the hardest is 6×6. */
export default function SudokuGame({ onFinish, difficulty, seed }: GameProps) {
  const puzzle = useMemo(() => buildSudoku(seed, difficulty), [seed, difficulty]);
  const { n, boxR, boxC, solution, blank, symbols, symbolSet } = puzzle;
  const show = (v: number | null) => (v === null ? '' : symbols[v - 1]);
  const [grid, setGrid] = useState<(number | null)[][]>(() =>
    solution.map((row, r) => row.map((v, c) => (blank.has(r * n + c) ? null : v))),
  );
  const [selected, setSelected] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<'correct' | 'wrong' | null>(null);

  function pickNumber(v: number) {
    if (!selected || result) return;
    const [r, c] = selected;
    setGrid((g) => g.map((row, ri) => row.map((x, ci) => (ri === r && ci === c ? v : x))));
  }

  function checkAnswer() {
    const valid = isValidSudoku(grid, n, boxR, boxC);
    let correct = 0;
    blank.forEach((i) => {
      if (grid[Math.floor(i / n)][i % n] === solution[Math.floor(i / n)][i % n]) correct += 1;
    });
    const score = valid ? 100 : Math.round((correct / blank.size) * 100);
    setResult(valid ? 'correct' : 'wrong');
    setTimeout(() => onFinish(score), 900);
  }

  const filledCount = [...blank].filter((i) => grid[Math.floor(i / n)][i % n] !== null).length;
  const cell = n === 6 ? 'size-11 text-lg sm:size-12' : 'size-14 text-xl sm:size-16';

  return (
    <div className="flex flex-col items-center">
      <p className="mb-4 text-center text-body-sm text-text-500">
        {symbolSet === 'Rəqəmlər'
          ? `Hər sətirdə, sütunda və qalın xəttli qutuda 1–${n} rəqəmləri bir dəfə olmalıdır.`
          : `Hər sətirdə, sütunda və qalın xəttli qutuda hər şəkil bir dəfə olmalıdır.`}
      </p>
      <div className="grid w-fit overflow-hidden rounded-xl border-2 border-text-900" style={{ gridTemplateColumns: `repeat(${n}, auto)` }}>
        {grid.map((row, r) =>
          row.map((val, c) => {
            const isBlank = blank.has(r * n + c);
            const isSelected = selected?.[0] === r && selected?.[1] === c;
            const right = c < n - 1 ? ((c + 1) % boxC === 0 ? 'border-r-2 border-r-text-900' : 'border-r border-r-border') : '';
            const bottom = r < n - 1 ? ((r + 1) % boxR === 0 ? 'border-b-2 border-b-text-900' : 'border-b border-b-border') : '';
            return (
              <button
                key={`${r}-${c}`}
                disabled={!isBlank || !!result}
                onClick={() => setSelected([r, c])}
                aria-label={`Sətir ${r + 1}, sütun ${c + 1}`}
                className={`flex items-center justify-center font-bold ${cell} ${right} ${bottom} ${
                  isBlank ? (isSelected ? 'bg-purple-100 ring-2 ring-purple-600 ring-inset' : 'bg-purple-50 text-purple-700') : 'bg-surface-alt text-text-900'
                }`}
              >
                {show(val)}
              </button>
            );
          }),
        )}
      </div>

      <div className="mt-5 flex flex-wrap justify-center gap-2.5">
        {Array.from({ length: n }, (_, i) => i + 1).map((v) => (
          <motion.button
            key={v}
            whileTap={{ scale: 0.9 }}
            onClick={() => pickNumber(v)}
            aria-label={symbols[v - 1]}
            className="flex size-12 items-center justify-center rounded-xl bg-grad-primary text-lg font-bold text-white"
          >
            {symbols[v - 1]}
          </motion.button>
        ))}
      </div>

      <p className="mt-4 text-body-sm text-text-500">
        <span className="tabular-nums">{filledCount} / {blank.size}</span> dolduruldu
      </p>

      <button
        onClick={checkAnswer}
        disabled={filledCount < blank.size || !!result}
        type="button"
        className="press mt-4 flex h-12 items-center gap-2 rounded-xl bg-green-600 px-6 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Check size={16} /> Yoxla
      </button>

      {result && (
        <p className={`mt-3 font-bold ${result === 'correct' ? 'text-green-600' : 'text-amber-text'}`}>
          {result === 'correct' ? 'Əla! Hamısı düzgündür! 🎉' : 'Bəzi xanalar səhvdir, amma cəhd üçün təbriklər!'}
        </p>
      )}
    </div>
  );
}
