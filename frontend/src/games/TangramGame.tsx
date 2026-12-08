import { useMemo, useState, type CSSProperties } from 'react';
import { motion } from 'framer-motion';
import type { GameProps } from '../lib/gameDaily';
import { buildTangram, type TangramPiece as Piece } from '../lib/gameGenerators';

function PieceView({ piece, size = 30 }: { piece: Piece; size?: number }) {
  const base: CSSProperties = { width: size, height: size, transform: `rotate(${piece.rotate}deg)`, backgroundColor: piece.color };
  switch (piece.shape) {
    case 'triangle':
      return <div style={{ ...base, clipPath: 'polygon(50% 0%, 0% 100%, 100% 100%)' }} />;
    case 'parallelogram':
      return <div style={{ ...base, clipPath: 'polygon(25% 0%, 100% 0%, 75% 100%, 0% 100%)' }} />;
    case 'rectangle':
      return <div style={{ ...base, height: size * 0.5, borderRadius: 3 }} />;
    case 'circle':
      return <div style={{ ...base, width: size * 0.8, height: size * 0.8, borderRadius: '50%' }} />;
    case 'semicircle':
      return <div style={{ ...base, height: size * 0.5, borderRadius: `${size}px ${size}px 0 0` }} />;
    default:
      return <div style={{ ...base, borderRadius: 4 }} />;
  }
}

/** Which shapes make the picture? The day's seed picks the pictures and the
 *  wrong answers; harder levels add rounds, a near-miss option and (hardest)
 *  a fourth choice. */
export default function TangramGame({ onFinish, difficulty, seed }: GameProps) {
  const rounds = useMemo(() => buildTangram(seed, difficulty), [seed, difficulty]);
  const [round, setRound] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [pick, setPick] = useState<number | null>(null);

  const current = rounds[round];

  function choose(i: number) {
    if (pick !== null) return;
    setPick(i);
    const isRight = i === current.correct;
    if (isRight) setCorrectCount((c) => c + 1);
    setTimeout(() => {
      if (round + 1 < rounds.length) {
        setRound((r) => r + 1);
        setPick(null);
      } else {
        onFinish(Math.round(((correctCount + (isRight ? 1 : 0)) / rounds.length) * 100));
      }
    }, 800);
  }

  return (
    <div className="flex flex-col items-center">
      <p className="mb-1 text-5xl">{current.emoji}</p>
      <p className="mb-1 font-display font-semibold text-text-900">{current.label}</p>
      <p className="mb-1 text-body-sm text-text-500">Hansı fiqurlar birləşəndə bu şəkli yaradır?</p>
      <p className="mb-5 text-caption text-text-400">
        Şəkil {round + 1} / {rounds.length}
      </p>

      <div className={`grid gap-3 ${current.options.length === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
        {current.options.map((opt, i) => {
          const showState = pick !== null;
          const isRight = i === current.correct;
          return (
            <motion.button
              key={i}
              whileTap={{ scale: 0.92 }}
              onClick={() => choose(i)}
              className={`flex h-20 w-24 items-center justify-center gap-1 rounded-xl border-2 p-2 ${
                showState && isRight
                  ? 'border-green-600 bg-green-50'
                  : showState && pick === i
                    ? 'border-red-500 bg-red-50'
                    : 'border-border bg-surface-alt hover:border-purple-300'
              }`}
            >
              {opt.map((piece, pi) => (
                <PieceView key={pi} piece={piece} size={opt.length === 3 ? 24 : 30} />
              ))}
            </motion.button>
          );
        })}
      </div>
      <p className="mt-6 text-body-sm font-bold text-text-500">
        Düzgün: {correctCount} / {round + (pick !== null ? 1 : 0)}
      </p>
    </div>
  );
}
