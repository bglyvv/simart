import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { GameProps } from '../lib/gameDaily';
import { buildColors, COLOR_LEVELS } from '../lib/gameGenerators';

const PALETTE = [
  { id: 0, className: 'bg-red-600', label: 'Qırmızı' },
  { id: 1, className: 'bg-blue-600', label: 'Göy' },
  { id: 2, className: 'bg-green-600', label: 'Yaşıl' },
  { id: 3, className: 'bg-amber-500', label: 'Sarı' },
  { id: 4, className: 'bg-purple-600', label: 'Bənövşəyi' },
  { id: 5, className: 'bg-pink-500', label: 'Çəhrayı' },
];

/** Repeat the flashing colours. The day's seed decides the sequence and, on
 *  harder levels, sometimes asks for it in reverse; harder levels also go
 *  longer, flash faster and (hardest) use six colours. */
export default function ColorGame({ onFinish, difficulty, seed }: GameProps) {
  const level = COLOR_LEVELS[difficulty];
  const colors = PALETTE.slice(0, level.colors);
  // the whole sequence (and the reverse mode) is decided up front from the seed
  const { sequence: full, reverse } = useMemo(() => buildColors(seed, difficulty), [seed, difficulty]);
  const [length, setLength] = useState(1);
  const [phase, setPhase] = useState<'showing' | 'input' | 'over'>('showing');
  const [activeFlash, setActiveFlash] = useState<number | null>(null);
  const [playerStep, setPlayerStep] = useState(0);
  const finishedRef = useRef(false);
  const [ended, setEnded] = useState(false);
  const shown = full.slice(0, length);
  // what the player has to press: the shown colours, or them backwards
  const sequence = reverse ? [...shown].reverse() : shown;

  // play the sequence whenever a new length starts
  useEffect(() => {
    if (phase !== 'showing') return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    full.slice(0, length).forEach((color, i) => {
      timers.push(setTimeout(() => setActiveFlash(color), 300 + i * level.step));
      timers.push(setTimeout(() => setActiveFlash(null), 300 + i * level.step + level.step * 0.55));
    });
    timers.push(
      setTimeout(() => {
        setPlayerStep(0);
        setPhase('input');
      }, 300 + length * level.step),
    );
    return () => timers.forEach(clearTimeout);
  }, [phase, length, full, level.step]);

  function finish(reached: number, success: boolean) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setEnded(true);
    const score = success ? 100 : Math.min(95, Math.round(((reached - 1) / level.maxLevel) * 100));
    setPhase('over');
    setTimeout(() => onFinish(score), 700);
  }

  function press(colorId: number) {
    if (phase !== 'input') return;
    setActiveFlash(colorId);
    setTimeout(() => setActiveFlash(null), 200);
    if (colorId !== sequence[playerStep]) {
      finish(length, false);
      return;
    }
    const nextStep = playerStep + 1;
    if (nextStep < length) {
      setPlayerStep(nextStep);
      return;
    }
    if (length >= level.maxLevel) {
      finish(length, true);
      return;
    }
    setPhase('over');
    setTimeout(() => {
      setLength((l) => l + 1);
      setPhase('showing');
    }, 600);
  }

  return (
    <div className="flex flex-col items-center">
      <p className="mb-5 text-body-sm font-bold text-text-500">
        {phase === 'showing' && 'Diqqətlə izlə…'}
        {phase === 'input' && `${reverse ? 'Sıranı TƏRSİNƏ təkrarla' : 'Sıranı təkrarla'} · Səviyyə ${length}`}
        {phase === 'over' && (ended ? 'Oyun bitdi!' : 'Əla! Növbəti…')}
      </p>
      <div className={`grid gap-3 ${level.colors === 6 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {colors.map((c) => (
          <motion.button
            key={c.id}
            disabled={phase !== 'input'}
            onClick={() => press(c.id)}
            aria-label={c.label}
            animate={{ scale: activeFlash === c.id ? 1.08 : 1, opacity: activeFlash === c.id ? 1 : 0.8 }}
            whileTap={{ scale: 0.92 }}
            className={`size-20 rounded-2xl sm:size-24 ${c.className} ${activeFlash === c.id ? 'ring-4 ring-white' : ''}`}
          />
        ))}
      </div>
      {reverse && (
        <p className="mt-4 rounded-full bg-[#fff4dc] px-3 py-1 text-caption font-bold text-[#8a6100]">
          🔄 Tərs rejim: rəngləri sondan əvvələ doğru bas
        </p>
      )}
      <p className="mt-3 text-body-sm text-text-400">Maksimum səviyyə: {level.maxLevel}</p>
    </div>
  );
}
