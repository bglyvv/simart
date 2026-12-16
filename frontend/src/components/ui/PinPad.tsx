import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Delete } from 'lucide-react';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'];

// Only the most recently mounted pad listens to the physical keyboard, so a
// pad in a dialog doesn't also type into one on the page behind it.
const padStack: number[] = [];
let nextPadId = 1;

/** A real, working PIN pad: digits fill in, backspace works, and `onComplete`
 *  fires once `length` digits have been entered. `onComplete` may return a
 *  Promise (a real backend verify call) — the pad disables itself and shows
 *  a brief "yoxlanılır..." state while awaiting it, rather than looking like
 *  it silently did nothing during that round trip.
 *
 *  A physical keyboard works too while the pad is on screen: digits,
 *  Backspace, and Enter (Enter does nothing extra: the pad submits itself at
 *  the last digit). Typing into a text field elsewhere is left alone. */
export default function PinPad({
  length = 4,
  onComplete,
  dark = true,
}: {
  length?: number;
  onComplete: (pin: string) => boolean | void | Promise<boolean | void>;
  dark?: boolean;
}) {
  const [value, setValue] = useState('');
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  async function press(key: string) {
    if (busy || key === '') return;
    if (key === 'back') {
      setValue((v) => v.slice(0, -1));
      return;
    }
    if (value.length >= length) return;
    const next = value + key;
    setValue(next);
    if (next.length === length) {
      setBusy(true);
      const ok = await onComplete(next);
      setBusy(false);
      if (ok === false) {
        setShake(true);
        setTimeout(() => {
          setShake(false);
          setValue('');
        }, 450);
      }
    }
  }

  // Latest press() for the document listener, without re-subscribing on
  // every digit.
  const pressRef = useRef(press);
  useEffect(() => {
    pressRef.current = press;
  });

  useEffect(() => {
    const id = nextPadId++;
    padStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (padStack[padStack.length - 1] !== id) return;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      // A dialog that doesn't contain this pad is on top of it.
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      const topDialog = dialogs[dialogs.length - 1];
      if (topDialog && !topDialog.contains(rootRef.current)) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        void pressRef.current(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        void pressRef.current('back');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const i = padStack.indexOf(id);
      if (i >= 0) padStack.splice(i, 1);
    };
  }, []);

  const dotBase = dark ? 'border-white/25 bg-white/15' : 'border-border bg-surface-alt';
  const dotFilled = dark ? 'border-white bg-white' : 'border-primary bg-primary';
  const keyBase = dark
    ? 'border border-white/10 bg-white/6 text-white hover:bg-white/12'
    : 'border border-border bg-surface-alt text-text-900 hover:bg-border-soft';

  return (
    <div ref={rootRef}>
      <motion.div
        role="status"
        aria-label={`${value.length} / ${length} rəqəm`}
        className="mb-2 flex justify-center gap-3"
        animate={shake ? { x: [0, -8, 8, -8, 8, 0] } : {}}
        transition={{ duration: 0.4 }}
      >
        {Array.from({ length }).map((_, i) => (
          <div key={i} className={`size-4 rounded-full border transition-colors ${i < value.length ? dotFilled : dotBase}`} />
        ))}
      </motion.div>

      <p className={`mb-4 h-4 text-center text-caption ${dark ? 'text-white/70' : 'text-text-500'}`}>
        {busy ? 'Yoxlanılır...' : ''}
      </p>

      <div className={`grid grid-cols-3 gap-3 ${busy ? 'opacity-50' : ''}`}>
        {KEYS.map((key, i) => (
          <button
            key={i}
            type="button"
            disabled={key === '' || busy}
            onClick={() => void press(key)}
            aria-label={key === 'back' ? 'Sil' : undefined}
            className={`press-deep flex h-14 items-center justify-center rounded-sm text-lg font-semibold ${
              key === '' ? 'invisible' : keyBase
            }`}
          >
            {key === 'back' ? <Delete size={18} /> : key}
          </button>
        ))}
      </div>
    </div>
  );
}
