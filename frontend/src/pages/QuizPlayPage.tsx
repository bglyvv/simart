import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Check, Hourglass, Loader2, X } from 'lucide-react';
import LogoMark from '../components/LogoMark';
import ConnectionBanner from '../components/ui/ConnectionBanner';
import TimeBar from '../components/exam/TimeBar';
import ScreenshotShield from '../components/exam/ScreenshotShield';
import { useScreenshotShield } from '../lib/useScreenshotShield';
import { BombIntro, DoublePointsBadge } from '../components/exam/DoublePoints';
import { useOnline } from '../lib/useOnline';
import { bigCelebrate } from '../lib/confetti';
import { useCountdown } from '../lib/useCountdown';
import {
  checkPin,
  joinQuiz,
  OPTION_COLORS,
  ordinalAz,
  OPTION_SHAPES,
  playerAnswer,
  playerState,
  useLongPoll,
  type PlayerView,
} from '../lib/quizService';

const tokenKey = (pin: string) => `simart-quiz-${pin}`;
const MEDALS = ['🥇', '🥈', '🥉'];

function readToken(pin: string): string | null {
  try {
    return sessionStorage.getItem(tokenKey(pin));
  } catch {
    return null;
  }
}

/** /quiz (enter a PIN) and /quiz/:pin (pick a name, then play). Public, no
 *  account: the QR on the host screen opens /quiz/<pin> directly. The player
 *  token lives in sessionStorage, so a refresh rejoins the same game. */
export default function QuizPlayPage() {
  const { pin = '' } = useParams();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(() => (pin ? readToken(pin) : null));
  const [offline, setOffline] = useState(false);
  // Screenshot shield while joined in a game (nothing is counted here).
  const shielded = useScreenshotShield(!!token);

  return (
    <div className="flex min-h-dvh flex-col bg-grad-focus text-white [overflow-wrap:anywhere]">
      <ConnectionBanner show={!!token && offline} message="Bağlantı kəsildi, yenidən qoşulur… Xalların saxlanılıb." />
      <header className="flex items-center justify-center px-4 py-4">
        <LogoMark height={30} variant="dark" />
      </header>
      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-10">
        {!pin ? (
          <PinForm onPin={(p) => navigate(`/quiz/${p}`)} />
        ) : !token ? (
          <NameForm
            pin={pin}
            onJoined={(t) => {
              try {
                sessionStorage.setItem(tokenKey(pin), t);
              } catch {
                /* private mode: the game still works until a refresh */
              }
              setToken(t);
            }}
            onBadPin={() => navigate('/quiz')}
          />
        ) : (
          <Game
            token={token}
            onOfflineChange={setOffline}
            onGone={() => {
              try {
                sessionStorage.removeItem(tokenKey(pin));
              } catch {
                /* ignore */
              }
              setToken(null);
            }}
          />
        )}
      </main>
      {!!token && <ScreenshotShield shielded={shielded} message="Viktorinaya qayıtmaq üçün bu pəncərəyə klikləyin" />}
    </div>
  );
}

const cardClass = 'w-full max-w-sm rounded-3xl bg-white p-6 text-center text-text-900 shadow-float';
const inputClass =
  'h-16 w-full rounded-2xl border-2 border-border bg-surface px-4 text-center text-2xl font-bold text-text-900 outline-none transition-[border-color,box-shadow] duration-[140ms] ease-out placeholder:text-text-400 focus:border-primary focus:shadow-[var(--ring)]';
const bigButton =
  'press mt-4 flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-lg font-bold text-white hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50';

function PinForm({ onPin }: { onPin: (pin: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = value.replace(/\D/g, '');
    if (p.length !== 6) {
      setError('PIN 6 rəqəmdir.');
      return;
    }
    setBusy(true);
    try {
      await checkPin(p);
      onPin(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tapılmadı.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={cardClass}>
      <h1 className="font-display text-2xl font-bold">Viktorinaya qoşul</h1>
      <p className="mt-1 text-body-sm text-text-500">Ekrandakı oyun PIN-ini yaz</p>
      <input
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError('');
        }}
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="go"
        autoFocus
        maxLength={7}
        placeholder="PIN"
        aria-label="Oyun PIN-i"
        className={`${inputClass} mt-5 tracking-[0.3em]`}
      />
      {error && <p role="alert" className="mt-3 text-body-sm font-semibold text-error">{error}</p>}
      <button type="submit" disabled={busy} aria-busy={busy || undefined} className={bigButton}>
        {busy ? <Loader2 className="animate-spin" aria-label="Yoxlanılır" /> : 'Davam et'}
      </button>
    </form>
  );
}

function NameForm({ pin, onJoined, onBadPin }: { pin: string; onJoined: (token: string) => void; onBadPin: () => void }) {
  const [title, setTitle] = useState<string | null>(null);
  const [notFound, setNotFound] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    checkPin(pin)
      .then((r) => !cancelled && setTitle(r.title))
      .catch((err) => !cancelled && setNotFound(err instanceof Error ? err.message : 'Tapılmadı.'));
    return () => {
      cancelled = true;
    };
  }, [pin]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await joinQuiz(pin, name);
      onJoined(r.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Qoşulmaq alınmadı.');
    } finally {
      setBusy(false);
    }
  }

  if (notFound)
    return (
      <div className={cardClass}>
        <p className="text-lg font-semibold">{notFound}</p>
        <button type="button" onClick={onBadPin} className={bigButton}>
          Başqa PIN yaz
        </button>
      </div>
    );

  return (
    <form onSubmit={submit} className={cardClass}>
      <p className="text-caption font-bold tracking-wide text-text-500">PIN {pin}</p>
      <h1 className="mt-1 font-display text-2xl font-bold">{title ?? '...'}</h1>
      <p className="mt-1 text-body-sm text-text-500">Oyunda görünəcək adını yaz</p>
      <input
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setError('');
        }}
        autoComplete="off"
        autoCapitalize="words"
        spellCheck={false}
        enterKeyHint="go"
        autoFocus
        maxLength={20}
        placeholder="Ad"
        aria-label="Ad"
        className={`${inputClass} mt-5`}
      />
      {error && <p role="alert" className="mt-3 text-body-sm font-semibold text-error">{error}</p>}
      <button type="submit" disabled={busy || name.trim().length < 2} aria-busy={busy || undefined} className={bigButton}>
        {busy ? <Loader2 className="animate-spin" aria-label="Qoşulur" /> : 'Qoşul'}
      </button>
    </form>
  );
}

function Game({
  token,
  onGone,
  onOfflineChange,
}: {
  token: string;
  onGone: () => void;
  onOfflineChange: (offline: boolean) => void;
}) {
  const poll = useCallback((after: number, signal: AbortSignal) => playerState(token, after, signal), [token]);
  const { state, gone, receivedAt, connected } = useLongPoll<PlayerView>(token, poll);
  const online = useOnline();
  const offline = !gone && (!online || !connected);
  useEffect(() => {
    onOfflineChange(offline);
  }, [offline, onOfflineChange]);
  const [sending, setSending] = useState(false);
  const seconds = useCountdown(state?.remainingMs ?? 0, receivedAt, state?.phase === 'question');
  const nextSeconds = useCountdown(state?.nextInMs ?? 0, receivedAt, state?.phase === 'reveal' && !!state?.autoAdvance);
  // Picks and errors belong to one question screen; keyed so a new question starts clean.
  const questionKey = state ? `${state.questionIndex}-${state.phase}` : '';
  const [pickedFor, setPickedFor] = useState({ key: '', ids: [] as string[] });
  const [errorFor, setErrorFor] = useState({ key: '', text: '' });
  const picked = pickedFor.key === questionKey ? pickedFor.ids : [];
  const error = errorFor.key === questionKey ? errorFor.text : '';
  const setPicked = (update: (ids: string[]) => string[]) => setPickedFor({ key: questionKey, ids: update(picked) });
  const setError = (text: string) => setErrorFor({ key: questionKey, text });

  const phase = state?.phase;
  const rank = state?.rank ?? 0;
  const hidden = !!state?.resultsHidden;
  useEffect(() => {
    if (phase === 'ended' && !hidden && rank > 0 && rank <= 3) bigCelebrate();
  }, [phase, hidden, rank]);

  async function send(optionIds: string[]) {
    setSending(true);
    try {
      await playerAnswer(token, optionIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Göndərilmədi.');
    } finally {
      setSending(false);
    }
  }

  if (gone)
    return (
      <div className={cardClass}>
        <p className="text-lg font-semibold">Bu oyun artıq bitib və ya tapılmadı.</p>
        <button type="button" onClick={onGone} className={bigButton}>
          Yenidən qoşul
        </button>
      </div>
    );
  if (!state) return <Loader2 size={36} className="animate-spin text-white/80" role="status" aria-label="Yüklənir" />;

  const scoreLine = state.resultsHidden ? (
    <p className="mt-3 text-white/80">{state.nickname}</p>
  ) : (
    <p className="mt-3 text-white/80">
      {state.nickname} · <span className="tabular-nums">{state.score}</span> xal{state.rank ? ` · ${ordinalAz(state.rank)} yer` : ''}
    </p>
  );

  if (state.phase === 'lobby')
    return (
      <div className="text-center">
        <motion.p initial={{ scale: 0.8 }} animate={{ scale: 1 }} className="font-display text-3xl font-bold">
          Qoşuldun, {state.nickname}! 🎉
        </motion.p>
        <p className="mt-3 text-lg text-white/80">Adını ekranda gör. Müəllim başladanda sual burada çıxacaq.</p>
        <p className="mt-6 text-white/60">{state.playerCount} oyunçu qoşulub</p>
      </div>
    );

  if (state.phase === 'intro')
    return (
      <div className="flex min-h-[70dvh] w-full flex-col items-center">
        <p className="font-semibold text-white/70">
          Sual {state.questionIndex + 1} / {state.questionCount}
        </p>
        <BombIntro key={`bomb-${state.questionIndex}`} big={false} />
      </div>
    );

  if (state.phase === 'question' && state.question) {
    if (state.answered)
      return (
        <div className="text-center">
          <Loader2 size={40} className="mx-auto animate-spin text-white/80" />
          <p className="mt-4 font-display text-2xl font-bold">Cavab qəbul olundu!</p>
          <p className="mt-2 text-white/75">Digərlərini gözləyirik...</p>
        </div>
      );
    const multiple = state.question.type === 'multiple';
    return (
      <div className="flex w-full max-w-lg flex-col gap-4">
        <div className="flex items-center justify-between text-white/80">
          <span className="flex items-center gap-2 font-semibold">
            Sual {state.questionIndex + 1} / {state.questionCount}
            {state.question.doublePoints && <DoublePointsBadge key={`dpb-${state.questionIndex}`} />}
          </span>
          <span className="flex size-12 items-center justify-center rounded-full bg-white text-xl font-black tabular-nums text-text-900" aria-label={`${seconds} saniyə qalıb`}>
            {seconds}
          </span>
        </div>
        <p className="rounded-2xl bg-white p-5 text-center font-display text-xl font-bold text-text-900">{state.question.text}</p>
        <TimeBar remainingMs={state.remainingMs} limitSeconds={state.question.timeLimitSeconds} receivedAt={receivedAt} />
        {multiple && <p className="text-center text-white/80">Bir neçə düzgün cavab var — hamısını seç, sonra göndər.</p>}
        <div className="grid grid-cols-2 gap-3">
          {state.question.options.map((o, i) => {
            const on = picked.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                aria-pressed={multiple ? on : undefined}
                disabled={sending}
                onClick={() => {
                  if (!multiple) {
                    void send([o.id]);
                    return;
                  }
                  setPicked((p) => (p.includes(o.id) ? p.filter((x) => x !== o.id) : [...p, o.id]));
                }}
                className={`flex min-h-28 flex-col items-center justify-center gap-2 rounded-2xl p-3 text-lg font-bold transition-transform active:scale-95 ${OPTION_COLORS[i]} ${
                  multiple && on ? 'ring-4 ring-white' : ''
                }`}
              >
                <span className="text-3xl">{OPTION_SHAPES[i]}</span>
                <span className="leading-tight">{o.text}</span>
              </button>
            );
          })}
        </div>
        {multiple && (
          <button
            type="button"
            onClick={() => void send(picked)}
            disabled={sending || picked.length === 0}
            className="press h-14 rounded-2xl bg-white text-lg font-bold tabular-nums text-text-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Göndər ({picked.length})
          </button>
        )}
        {error && <p role="alert" className="text-center font-semibold text-red-200">{error}</p>}
      </div>
    );
  }

  if (state.phase === 'reveal' && state.resultsHidden)
    return (
      <div className="text-center">
        <Hourglass size={44} className="mx-auto text-white/80" />
        <p className="mt-4 font-display text-2xl font-bold">{state.answered ? 'Cavabın qəbul olundu' : 'Vaxt bitdi'}</p>
        <p className="mt-2 text-white/75">
          Düzgün cavablar və xallar sonda göstəriləcək.{' '}
          {state.autoAdvance ? `Növbəti sual ${nextSeconds} saniyəyə…` : 'Növbəti sual gözlənilir…'}
        </p>
        {scoreLine}
      </div>
    );

  if (state.phase === 'reveal')
    return (
      <motion.div initial={{ scale: 0.85, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="text-center">
        <div className={`mx-auto flex size-24 items-center justify-center rounded-full ${state.lastCorrect ? 'bg-[#26890c]' : 'bg-[#e21b3c]'}`}>
          {state.lastCorrect ? <Check size={52} /> : <X size={52} />}
        </div>
        <p className="mt-5 font-display text-3xl font-bold">{state.lastCorrect ? 'Düzdür!' : state.answered ? 'Səhvdir' : 'Vaxt bitdi'}</p>
        {state.lastCorrect && (
          <p className="mt-2 text-2xl font-bold">
            +{state.lastPoints}
            {state.question?.doublePoints && <span className="ml-2 rounded-full bg-[#d89e00] px-2 py-0.5 text-base">2×</span>}
          </p>
        )}
        {scoreLine}
        {state.autoAdvance && (
          <p className="mt-4 text-white/70">
            {state.questionIndex + 1 < state.questionCount ? 'Növbəti sual' : 'Nəticələr'} {nextSeconds} saniyəyə…
          </p>
        )}
      </motion.div>
    );

  // ended, results not declared yet (the poll keeps waiting for them)
  if (state.resultsHidden)
    return (
      <div className="text-center">
        <p className="text-5xl">🏁</p>
        <p className="mt-3 font-display text-3xl font-bold">Viktorina bitdi!</p>
        <p className="mt-2 text-white/75">Nəticələr müəllim elan edəndə burada görünəcək.</p>
        {scoreLine}
      </div>
    );

  // ended
  return (
    <div className="flex w-full max-w-sm flex-col items-center text-center">
      <p className="text-6xl">{MEDALS[state.rank - 1] ?? '🎯'}</p>
      <p className="mt-3 font-display text-3xl font-bold">{ordinalAz(state.rank)} yer</p>
      {scoreLine}
      {state.leaderboard.length > 0 && (
        <div className="mt-6 w-full rounded-2xl bg-white/10 p-4 text-left">
          {state.leaderboard.map((r) => (
            <div key={r.nickname} className={`flex items-center gap-3 py-1.5 ${r.nickname === state.nickname ? 'font-bold' : ''}`}>
              <span className="w-8 text-center">{MEDALS[r.rank - 1] ?? r.rank}</span>
              <span className="flex-1 truncate">{r.nickname}</span>
              <span className="font-mono tabular-nums">{r.score}</span>
            </div>
          ))}
        </div>
      )}
      {state.review.length > 0 && (
        <div className="mt-6 w-full rounded-2xl bg-white/10 p-4 text-left">
          <p className="mb-2 font-bold">Cavabların</p>
          <ol className="flex flex-col gap-3">
            {state.review.map((r, i) => (
              <li key={i} className="text-body-sm">
                <p className="flex items-start gap-2 font-semibold">
                  {r.yourCorrect ? <Check size={16} className="mt-0.5 shrink-0 text-[#7ee07e]" /> : <X size={16} className="mt-0.5 shrink-0 text-red-300" />}
                  <span className="flex-1">
                    {i + 1}. {r.text}
                  </span>
                  <span className="font-mono">{r.yourPoints > 0 ? `+${r.yourPoints}` : '0'}</span>
                </p>
                <p className="mt-1 pl-6 text-white/75">
                  Düzgün: {r.options.filter((o) => o.correct).map((o) => o.text).join(', ')}
                  {r.yourOptionIds.length === 0 && ' · cavab vermədin'}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
      <button type="button" onClick={onGone} className="press mt-6 h-12 rounded-2xl bg-white px-6 font-bold text-text-900">
        Yeni oyuna qoşul
      </button>
    </div>
  );
}
