import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Delete } from 'lucide-react';
import type { GameProps } from '../lib/gameDaily';
import { buildWords, WORD_DECOYS as DECOYS } from '../lib/gameGenerators';

/** Build the word from its letters. The day's seed picks the words; harder
 *  levels have longer words and extra letters that don't belong. */
export default function WordGame({ onFinish, difficulty, seed }: GameProps) {
  const rounds = useMemo(() => buildWords(seed, difficulty), [seed, difficulty]);
  const [round, setRound] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [usedIdx, setUsedIdx] = useState<number[]>([]);
  const [feedback, setFeedback] = useState<'right' | 'wrong' | null>(null);

  const current = rounds[round];
  const answer = usedIdx.map((i) => current.tiles[i]);

  function pickLetter(i: number) {
    if (usedIdx.includes(i) || feedback) return;
    const nextIdx = [...usedIdx, i];
    setUsedIdx(nextIdx);
    if (nextIdx.length < current.letters.length) return;
    const isRight = nextIdx.map((x) => current.tiles[x]).join('') === current.word;
    setFeedback(isRight ? 'right' : 'wrong');
    if (isRight) setCorrectCount((c) => c + 1);
    setTimeout(() => {
      if (round + 1 < rounds.length) {
        setRound((r) => r + 1);
        setUsedIdx([]);
        setFeedback(null);
      } else {
        onFinish(Math.round(((correctCount + (isRight ? 1 : 0)) / rounds.length) * 100));
      }
    }, 900);
  }

  function removeLast() {
    if (feedback) return;
    setUsedIdx((u) => u.slice(0, -1));
  }

  return (
    <div className="flex flex-col items-center">
      <p className="mb-2 text-5xl">{current.emoji}</p>
      <p className="mb-5 text-body-sm text-text-500">
        Söz {round + 1} / {rounds.length}
        {DECOYS[difficulty] > 0 && ` · ${DECOYS[difficulty]} artıq hərf var`}
      </p>

      <div className="mb-6 flex min-h-12 flex-wrap justify-center gap-2">
        {current.letters.map((_, i) => (
          <span
            key={i}
            className={`flex size-11 items-center justify-center rounded-lg border-2 text-lg font-bold ${
              feedback === 'right'
                ? 'border-green-600 bg-green-100 text-green-700'
                : feedback === 'wrong'
                  ? 'border-red-500 bg-red-100 text-red-600'
                  : 'border-border bg-surface-alt text-text-900'
            }`}
          >
            {answer[i] ?? ''}
          </span>
        ))}
      </div>
      {feedback === 'wrong' && <p className="-mt-3 mb-4 text-body-sm font-semibold text-text-500">Düzgün söz: {current.word}</p>}

      <div className="mb-5 flex flex-wrap justify-center gap-2">
        {current.tiles.map((letter, i) => (
          <motion.button
            key={i}
            whileTap={{ scale: 0.9 }}
            disabled={usedIdx.includes(i)}
            onClick={() => pickLetter(i)}
            className={`flex size-11 items-center justify-center rounded-lg text-lg font-bold transition-opacity ${
              usedIdx.includes(i) ? 'opacity-20' : 'bg-purple-100 text-purple-700 hover:bg-purple-200'
            }`}
          >
            {letter}
          </motion.button>
        ))}
      </div>

      <button type="button" onClick={removeLast} className="press flex min-h-11 items-center gap-1.5 px-3 text-body-sm font-semibold text-text-500 hover:text-text-900">
        <Delete size={14} /> Sil
      </button>

      <p className="mt-4 text-body-sm font-bold text-text-500">
        Düzgün: <span className="tabular-nums">{correctCount} / {round + (feedback ? 1 : 0)}</span>
      </p>
    </div>
  );
}
