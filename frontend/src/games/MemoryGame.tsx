import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import type { GameProps } from '../lib/gameDaily';
import { buildMemory, MEMORY_LEVELS } from '../lib/gameGenerators';

/** Find the pairs. The day's seed picks a theme (animals, fruit, transport,
 *  space, sport, the sea, food, music and school), the pictures and the
 *  layout; harder levels have more pairs. */
export default function MemoryGame({ onFinish, difficulty, seed }: GameProps) {
  const level = MEMORY_LEVELS[difficulty];
  const { theme, deck } = useMemo(() => buildMemory(seed, difficulty), [seed, difficulty]);
  const [flipped, setFlipped] = useState<number[]>([]);
  const [matched, setMatched] = useState<number[]>([]);
  const [moves, setMoves] = useState(0);

  useEffect(() => {
    if (flipped.length !== 2) return;
    const [a, b] = flipped;
    const timer = setTimeout(() => {
      setMoves((m) => m + 1);
      if (deck[a].icon === deck[b].icon) setMatched((m) => [...m, a, b]);
      setFlipped([]);
    }, 550);
    return () => clearTimeout(timer);
  }, [flipped, deck]);

  useEffect(() => {
    if (matched.length !== deck.length) return;
    const score = Math.max(40, Math.min(100, 100 - (moves - level.pairs) * level.penalty));
    const t = setTimeout(() => onFinish(score), 500);
    return () => clearTimeout(t);
  }, [matched, moves, deck.length, level, onFinish]);

  function handleClick(id: number) {
    if (flipped.length === 2 || flipped.includes(id) || matched.includes(id)) return;
    setFlipped((f) => [...f, id]);
  }

  return (
    <div>
      <p className="mb-1 text-center text-caption font-bold tracking-wide text-primary">Mövzu: {theme}</p>
      <p className="mb-3 text-center text-body-sm text-text-500">
        Hərəkət sayı: {moves} · Cütlər: {matched.length / 2} / {level.pairs}
      </p>
      <div className={`grid ${level.cols} gap-2 sm:gap-2.5`}>
        {deck.map((card) => {
          const isUp = flipped.includes(card.id) || matched.includes(card.id);
          return (
            <motion.button
              key={card.id}
              onClick={() => handleClick(card.id)}
              whileTap={{ scale: 0.92 }}
              className="aspect-square rounded-xl"
              style={{ perspective: 600 }}
              aria-label={isUp ? card.icon : 'Bağlı kart'}
            >
              <motion.div
                animate={{ rotateY: isUp ? 180 : 0 }}
                transition={{ duration: 0.4 }}
                className="relative size-full"
                style={{ transformStyle: 'preserve-3d' }}
              >
                <div
                  className="absolute inset-0 flex items-center justify-center rounded-xl bg-grad-primary text-xl text-white sm:text-2xl"
                  style={{ backfaceVisibility: 'hidden' }}
                >
                  ❓
                </div>
                <div
                  className={`absolute inset-0 flex items-center justify-center rounded-xl text-2xl sm:text-3xl ${
                    matched.includes(card.id) ? 'bg-green-100' : 'bg-purple-50'
                  }`}
                  style={{ transform: 'rotateY(180deg)', backfaceVisibility: 'hidden' }}
                >
                  {card.icon}
                </div>
              </motion.div>
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}
