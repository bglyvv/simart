import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { motion } from 'framer-motion';
import { ArrowLeft, Check, EyeOff, Megaphone, Play, SkipForward, Square, Users } from 'lucide-react';
import { toast } from 'sonner';
import LogoMark from '../LogoMark';
import BetaBanner from '../BetaBanner';
import ConnectionBanner from '../ui/ConnectionBanner';
import LoadingState from '../ui/LoadingState';
import { DUR, EASE_OUT } from '../ui/motion';
import TimeBar from './TimeBar';
import { BombIntro, DoublePointsBadge } from './DoublePoints';
import { SITE_HOST, SITE_ORIGIN } from '../../lib/siteUrl';
import { useOnline } from '../../lib/useOnline';
import { bigCelebrate } from '../../lib/confetti';
import { useCountdown } from '../../lib/useCountdown';
import { hostAction, hostState, OPTION_COLORS, OPTION_SHAPES, useLongPoll, type HostView } from '../../lib/quizService';

const MEDALS = ['🥇', '🥈', '🥉'];

/** The big screen a teacher/admin projects: QR + PIN lobby, questions with a
 *  countdown, the answer distribution, the leaderboard and a podium. */
export default function QuizHost({ sessionId, token, backPath }: { sessionId: string; token: string; backPath: string }) {
  const navigate = useNavigate();
  const poll = useCallback((after: number, signal: AbortSignal) => hostState(sessionId, after, token, signal), [sessionId, token]);
  const { state, gone, receivedAt, connected } = useLongPoll<HostView>(sessionId, poll);
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const seconds = useCountdown(state?.remainingMs ?? 0, receivedAt, state?.phase === 'question');
  const nextSeconds = useCountdown(state?.nextInMs ?? 0, receivedAt, state?.phase === 'reveal' && !!state?.autoAdvance);

  const phase = state?.phase;
  const endVisible = phase === 'ended' && !state?.resultsHidden;
  useEffect(() => {
    if (endVisible) bigCelebrate();
  }, [endVisible]);

  async function act(action: 'start' | 'reveal' | 'next' | 'end' | 'release') {
    setBusy(true);
    try {
      await hostAction(sessionId, action, token);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    } finally {
      setBusy(false);
    }
  }

  const joinUrl = state ? `${SITE_ORIGIN}/quiz/${state.pin}` : '';
  const btn = 'press-deep flex items-center gap-2 rounded-xl px-6 py-3 text-lg font-bold disabled:opacity-50';

  return (
    <div className="flex min-h-dvh flex-col bg-grad-focus text-white [overflow-wrap:anywhere]">
      <BetaBanner />
      <ConnectionBanner
        show={!gone && (!online || !connected)}
        message="Bağlantı kəsildi, yenidən qoşulur… Oyun serverdə davam edir: suallar vaxtı bitəndə özü açılır."
      />
      <header className="flex items-center justify-between gap-4 px-6 py-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate(backPath)}
            aria-label="Geri"
            className="press flex size-11 items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/20"
          >
            <ArrowLeft size={18} aria-hidden />
          </button>
          <LogoMark height={28} variant="dark" />
          {state && <span className="hidden font-display text-lg font-semibold sm:inline">{state.title}</span>}
        </div>
        {state && state.phase !== 'ended' && (
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 font-bold tabular-nums" aria-label={`${state.playerCount} oyunçu`}>
              <Users size={16} aria-hidden /> {state.playerCount}
            </span>
            <span className="rounded-full bg-white px-4 py-2 font-mono text-lg font-bold tracking-widest text-text-900">PIN {state.pin}</span>
            <button
              type="button"
              onClick={() => act('end')}
              disabled={busy}
              className="press flex h-11 items-center gap-1.5 rounded-full bg-white/10 px-4 text-body-sm font-semibold transition-colors hover:bg-white/20 disabled:opacity-50"
            >
              <Square size={14} aria-hidden /> Bitir
            </button>
          </div>
        )}
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-6 pb-10">
        {gone ? (
          <div className="text-center">
            <p className="text-2xl font-bold">Bu oyun artıq yoxdur.</p>
            <button type="button" onClick={() => navigate(backPath)} className={`${btn} mx-auto mt-6 bg-white text-text-900`}>
              Panelə qayıt
            </button>
          </div>
        ) : !state ? (
          <LoadingState className="text-lg text-white/80!" />
        ) : state.phase === 'lobby' ? (
          <div className="flex w-full max-w-5xl flex-col items-center gap-8 lg:flex-row lg:items-start">
            <div className="flex flex-col items-center gap-4 rounded-3xl bg-white p-6 text-text-900 shadow-float">
              <QRCodeSVG value={joinUrl} size={260} marginSize={1} />
              <p className="text-center text-body-sm text-text-500">
                Kameranı QR koda tutun
                <br />
                və ya açın: <span className="font-semibold text-text-900">{SITE_HOST}/quiz</span>
              </p>
              <p className="font-mono text-5xl font-black tracking-[0.2em]">{state.pin}</p>
            </div>
            <div className="flex flex-1 flex-col gap-5">
              <h1 className="font-display text-4xl font-bold">{state.title}</h1>
              <p className="text-lg text-white/75">
                {state.questionCount} sual · Oyunçular qoşulduqca burada görünəcək. Hamı hazır olanda başladın.
              </p>
              <div className="flex min-h-24 flex-wrap content-start gap-2">
                {state.players.length === 0 ? (
                  <p className="text-white/70">Oyunçular gözlənilir…</p>
                ) : (
                  state.players.map((p) => (
                    <motion.span
                      key={p}
                      initial={{ scale: 0.9, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ duration: DUR.pop, ease: EASE_OUT }}
                      className="rounded-full bg-white/15 px-4 py-2 text-lg font-semibold"
                    >
                      {p}
                    </motion.span>
                  ))
                )}
              </div>
              <button type="button" onClick={() => act('start')} disabled={busy || state.playerCount === 0} className={`${btn} self-start bg-white text-text-900`}>
                <Play size={20} aria-hidden /> Başlat
              </button>
            </div>
          </div>
        ) : state.phase === 'intro' ? (
          <div className="flex w-full flex-1 flex-col items-center">
            <p className="text-lg font-semibold text-white/70">
              Sual {state.questionIndex + 1} / {state.questionCount}
            </p>
            <BombIntro key={`bomb-${state.questionIndex}`} />
          </div>
        ) : state.phase === 'question' || state.phase === 'reveal' ? (
          <div className="flex w-full max-w-5xl flex-col gap-6">
            <div className="flex items-center justify-between text-white/70">
              <span className="flex items-center gap-3 text-lg font-semibold">
                Sual {state.questionIndex + 1} / {state.questionCount}
                {state.question?.doublePoints && <DoublePointsBadge key={`dpb-${state.questionIndex}`} />}
              </span>
              {state.phase === 'question' && (
                <span className="text-lg font-semibold tabular-nums">
                  {state.answeredCount} / {state.playerCount} cavab verib
                </span>
              )}
            </div>
            <div className="flex items-center gap-6 rounded-3xl bg-white p-6 text-text-900 shadow-float sm:p-8">
              <h2 className="flex-1 font-display text-2xl font-bold sm:text-4xl">{state.question?.text}</h2>
              {state.phase === 'question' && (
                <span className="flex size-20 shrink-0 items-center justify-center rounded-full bg-primary text-3xl font-black text-white tabular-nums" role="timer" aria-label={`${seconds} saniyə qalıb`}>
                  {seconds}
                </span>
              )}
            </div>
            {state.phase === 'question' && state.question && (
              <TimeBar remainingMs={state.remainingMs} limitSeconds={state.question.timeLimitSeconds} receivedAt={receivedAt} />
            )}
            {state.question?.type === 'multiple' && state.phase === 'question' && (
              <p className="text-center text-white/75">Bir neçə düzgün cavab var</p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {state.question?.options.map((o, i) => {
                const revealed = state.phase === 'reveal';
                const marks = revealed && !state.resultsHidden; // right answers shown now?
                const count = state.distribution[i] ?? 0;
                const max = Math.max(1, ...state.distribution);
                return (
                  <div
                    key={o.id}
                    className={`relative flex items-center gap-4 overflow-hidden rounded-2xl p-5 text-xl font-bold ${OPTION_COLORS[i]} ${
                      marks && !o.correct ? 'opacity-40' : ''
                    }`}
                  >
                    <span className="text-2xl">{OPTION_SHAPES[i]}</span>
                    <span className="flex-1">{o.text}</span>
                    {revealed && (
                      <span className="flex items-center gap-2">
                        {marks && o.correct && <Check size={26} aria-label="Düzgün cavab" />}
                        <span className="rounded-full bg-black/25 px-3 py-1 text-base tabular-nums">{count}</span>
                      </span>
                    )}
                    {revealed && <span className="absolute inset-x-0 bottom-0 h-1.5 bg-white/60" style={{ width: `${(count / max) * 100}%` }} />}
                  </div>
                );
              })}
            </div>
            <div className="flex flex-col items-center gap-5">
              {state.phase === 'question' ? (
                <button type="button" onClick={() => act('reveal')} disabled={busy} className={`${btn} bg-white text-text-900`}>
                  Cavabları göstər
                </button>
              ) : (
                <>
                  {state.resultsHidden && (
                    <p className="flex items-center gap-2 rounded-full bg-white/10 px-5 py-2 text-white/85">
                      <EyeOff size={16} aria-hidden /> Düzgün cavablar və xallar sonda göstəriləcək
                    </p>
                  )}
                  {state.leaderboard.length > 0 && (
                    <div className="w-full max-w-md rounded-2xl bg-white/10 p-4">
                      {state.leaderboard.map((r) => (
                        <div key={r.nickname} className="flex items-center gap-3 py-1.5 text-lg">
                          <span className="w-8 text-center font-bold">{MEDALS[r.rank - 1] ?? r.rank}</span>
                          <span className="min-w-0 flex-1 truncate font-semibold">{r.nickname}</span>
                          <span className="font-mono tabular-nums">{r.score}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {state.autoAdvance && (
                    <p className="text-white/80 tabular-nums">
                      {state.questionIndex + 1 < state.questionCount ? 'Növbəti sual' : 'Nəticələr'} {nextSeconds} saniyəyə başlayır…
                    </p>
                  )}
                  <button type="button" onClick={() => act('next')} disabled={busy} className={`${btn} bg-white text-text-900`}>
                    <SkipForward size={20} aria-hidden /> {state.questionIndex + 1 < state.questionCount ? 'Növbəti sual' : 'Nəticələr'}
                  </button>
                </>
              )}
            </div>
          </div>
        ) : state.canRelease ? (
          <div className="flex max-w-xl flex-col items-center gap-5 text-center">
            <h1 className="font-display text-4xl font-bold">Viktorina bitdi!</h1>
            <p className="text-lg text-white/80">
              {state.playerCount} oyunçu iştirak etdi. Nəticələr və düzgün cavablar hələ gizlidir — hazır olanda elan edin.
            </p>
            <button type="button" onClick={() => act('release')} disabled={busy} className={`${btn} bg-white text-text-900`}>
              <Megaphone size={20} aria-hidden /> Nəticələri elan et
            </button>
            <button
              type="button"
              onClick={() => navigate(backPath)}
              className="h-11 rounded-sm px-3 text-body-sm font-semibold text-white/80 transition-colors hover:text-white"
            >
              Panelə qayıt
            </button>
          </div>
        ) : (
          <div className="flex w-full max-w-3xl flex-col items-center gap-8">
            <h1 className="font-display text-4xl font-bold">Qaliblər</h1>
            <div className="flex items-end justify-center gap-4">
              {[1, 0, 2].map((idx) => {
                const r = state.leaderboard[idx];
                if (!r) return <div key={idx} className="w-28" />;
                const heights = ['h-44', 'h-32', 'h-24'];
                return (
                  <motion.div key={r.nickname} initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.3 * (2 - idx) }} className="flex w-28 flex-col items-center gap-2 sm:w-36">
                    <span className="text-4xl">{MEDALS[r.rank - 1] ?? r.rank}</span>
                    <span className="max-w-full truncate text-lg font-bold">{r.nickname}</span>
                    <span className="font-mono text-white/80 tabular-nums">{r.score}</span>
                    <div className={`w-full rounded-t-2xl bg-white/20 ${heights[idx]}`} />
                  </motion.div>
                );
              })}
            </div>
            {state.leaderboard.length > 3 && (
              <div className="w-full max-w-md rounded-2xl bg-white/10 p-4">
                {state.leaderboard.slice(3).map((r) => (
                  <div key={r.nickname} className="flex items-center gap-3 py-1 text-body">
                    <span className="w-8 text-center">{r.rank}</span>
                    <span className="flex-1">{r.nickname}</span>
                    <span className="font-mono tabular-nums">{r.score}</span>
                  </div>
                ))}
              </div>
            )}
            {state.review.length > 0 && (
              <div className="w-full rounded-2xl bg-white/10 p-5">
                <h2 className="mb-3 font-display text-xl font-bold">Düzgün cavablar</h2>
                <ol className="flex flex-col gap-3">
                  {state.review.map((r, i) => (
                    <li key={i}>
                      <p className="font-semibold">
                        {i + 1}. {r.text}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-2">
                        {r.options.map((o, j) => (
                          <span
                            key={o.id}
                            className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-body-sm ${o.correct ? 'bg-[#26890c] font-bold' : 'bg-white/10 text-white/70'}`}
                          >
                            {o.correct && <Check size={14} aria-label="Düzgün" />} {o.text} · {r.distribution[j] ?? 0}
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <button type="button" onClick={() => navigate(backPath)} className={`${btn} bg-white text-text-900`}>
              Panelə qayıt
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
