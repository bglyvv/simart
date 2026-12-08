import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import type { GameProps } from '../lib/gameDaily';
import { buildSequence } from '../lib/gameGenerators';

/** Find what comes next: numbers, letters and shape patterns. The day's seed
 *  makes new sequences; harder levels use harder rules and more rounds. */
export default function SequenceGame({ onFinish, difficulty, seed }: GameProps) {
  const rounds = useMemo(() => buildSequence(seed, difficulty), [seed, difficulty]);
  const [round, setRound] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [pick, setPick] = useState<string | null>(null);

  const current = rounds[round];

  function choose(option: string) {
    if (pick) return;
    setPick(option);
    const isRight = option === current.answer;
    if (isRight) setCorrectCount((c) => c + 1);
    setTimeout(() => {
      if (round + 1 < rounds.length) {
        setRound((r) => r + 1);
        setPick(null);
      } else {
        const finalCorrect = correctCount + (isRight ? 1 : 0);
        onFinish(Math.round((finalCorrect / rounds.length) * 100));
      }
    }, 700);
  }

  return (
    <div className="flex flex-col items-center">
      <p className="mb-5 text-body-sm text-text-500">
        Sual {round + 1} / {rounds.length}
      </p>
      <div className="mb-7 flex flex-wrap justify-center gap-2 text-xl font-bold sm:gap-3 sm:text-2xl">
        {current.prompt.map((p, i) => (
          <span
            key={i}
            className={`flex h-12 min-w-12 items-center justify-center rounded-xl px-2 sm:h-14 sm:min-w-14 ${
              p === '?' ? 'border-2 border-dashed border-purple-400 text-purple-400' : 'bg-surface-alt text-text-900'
            }`}
          >
            {p}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-3">
        {current.options.map((opt) => {
          const isPicked = pick === opt;
          const isRight = opt === current.answer;
          const showState = pick !== null;
          return (
            <motion.button
              key={opt}
              whileTap={{ scale: 0.92 }}
              onClick={() => choose(opt)}
              className={`flex h-14 min-w-14 items-center justify-center rounded-xl px-2 text-lg font-bold sm:h-16 sm:min-w-16 ${
                showState && isRight
                  ? 'bg-green-100 text-green-700 ring-2 ring-green-600'
                  : showState && isPicked
                    ? 'bg-red-100 text-red-600'
                    : 'bg-purple-50 text-purple-700 hover:bg-purple-100'
              }`}
            >
              {opt}
            </motion.button>
          );
        })}
      </div>
      <p className="mt-6 text-body-sm font-bold text-text-500">
        Düzgün: {correctCount} / {round + (pick ? 1 : 0)}
      </p>
    </div>
  );
}
