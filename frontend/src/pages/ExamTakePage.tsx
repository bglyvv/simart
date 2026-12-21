import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Clock, CloudOff, Hourglass, Loader2, Maximize, Send, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Modal from '../components/ui/Modal';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import ProgressBar from '../components/ui/ProgressBar';
import XpBurst from '../components/ui/XpBurst';
import ConnectionBanner from '../components/ui/ConnectionBanner';
import ExamPanelShell from '../components/ExamPanelShell';
import AttemptReview from '../components/exam/AttemptReview';
import StartCountdown from '../components/exam/StartCountdown';
import ScreenshotShield from '../components/exam/ScreenshotShield';
import { useScreenshotShield } from '../lib/useScreenshotShield';
import { useAppStore, useActiveChild, useFamilySession } from '../store/useAppStore';
import { bigCelebrate, celebrate } from '../lib/confetti';
import { isOffline } from '../lib/net';
import { useOnline } from '../lib/useOnline';
import {
  childExams,
  errorStatus,
  formatDateTime,
  formatScore,
  getAttempt,
  recordViolation,
  saveAnswers,
  startAttempt,
  submitAttempt,
  type AnswerInput,
  type AttemptResult,
  type AttemptStart,
  type ChildExam,
} from '../lib/examService';

type Answers = Record<string, { optionIds: string[]; text: string }>;
type SaveState = 'idle' | 'saving' | 'saved' | 'offline';

const AUTOSAVE_DELAY = 1500;
const SUBMIT_RETRY = 5000;
/** Leaving the exam panel this many times hands the exam in. */
const VIOLATION_LIMIT = 3;

const inFullscreen = () => typeof document !== 'undefined' && !!document.fullscreenElement;

function enterFullscreen() {
  // Must run inside a click; not every browser allows it (iPhone Safari
  // doesn't), in which case only tab/app switches are watched.
  document.documentElement.requestFullscreen?.().catch(() => {});
}

function leaveFullscreen() {
  if (inFullscreen()) document.exitFullscreen?.().catch(() => {});
}

// A local copy of the answers, in localStorage so it survives a closed tab.
// The server's autosaved copy is the one that counts; this is the backup for
// answers typed while offline.
const draftKey = (attemptId: string) => `simart-exam-draft-${attemptId}`;

function loadLocalDraft(attemptId: string): Answers | null {
  try {
    const raw = localStorage.getItem(draftKey(attemptId));
    return raw ? (JSON.parse(raw) as Answers) : null;
  } catch {
    return null;
  }
}

function storeLocalDraft(attemptId: string, answers: Answers) {
  try {
    localStorage.setItem(draftKey(attemptId), JSON.stringify(answers));
  } catch {
    /* storage full or blocked: the server copy still works */
  }
}

function clearLocalDraft(attemptId: string) {
  try {
    localStorage.removeItem(draftKey(attemptId));
  } catch {
    /* ignore */
  }
}

function toPayload(attempt: AttemptStart, answers: Answers): AnswerInput[] {
  return attempt.questions.map((q) => ({
    questionId: q.id,
    optionIds: answers[q.id]?.optionIds ?? [],
    text: answers[q.id]?.text ?? '',
  }));
}

/** /imtahanlar/:assignmentId — intro, one question per screen with an
 *  optional countdown, then the result.
 *
 *  Losing the connection is expected: answers are autosaved to the server a
 *  moment after each change (and kept in localStorage as a backup), so the
 *  child can keep working offline, resume on another tab/device, and if time
 *  runs out the server hands in what was saved. A hand-in that fails offline
 *  is retried automatically when the connection comes back. */
export default function ExamTakePage({ mode = 'app' }: { mode?: 'app' | 'panel' }) {
  const panel = mode === 'panel';
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const { assignmentId = '' } = useParams();
  const session = useFamilySession();
  const addXp = useAppStore((s) => s.addXp);
  const child = useActiveChild();
  const childId = child?.childId ?? '';
  const token = session?.token ?? '';
  const online = useOnline();

  const [info, setInfo] = useState<ChildExam | null>(null);
  const [infoAt, setInfoAt] = useState(0); // when `info` arrived (for the start countdown)
  const [attempt, setAttempt] = useState<AttemptStart | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [burst, setBurst] = useState<{ id: number; amount: number }[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [clockOffset, setClockOffset] = useState(0); // server time − device time
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [pendingSubmit, setPendingSubmit] = useState(false);
  const [reload, setReload] = useState(0);
  const [violations, setViolations] = useState(0);
  const [warning, setWarning] = useState(false);
  const awayRef = useRef(false); // counting one exit until the child is back
  const violationsRef = useRef(0);
  const submittingRef = useRef(false);
  const dirtyRef = useRef(false); // answers changed since the last successful autosave

  // Load the assignment (and the result when it's already handed in).
  useEffect(() => {
    if (!childId || !token) return;
    let cancelled = false;
    childExams(childId, token)
      .then(async (list) => {
        const found = list.find((e) => e.assignmentId === assignmentId);
        if (cancelled) return;
        if (!found) {
          setError('İmtahan tapılmadı.');
          return;
        }
        setError('');
        setInfo(found);
        setInfoAt(Date.now());
        if ((found.status === 'graded' || found.status === 'pending_review') && found.attemptId) {
          const r = await getAttempt(found.attemptId, token);
          if (!cancelled) {
            clearLocalDraft(found.attemptId);
            setAttempt(null);
            setResult(r);
          }
        }
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : 'Yüklənmədi.'));
    return () => {
      cancelled = true;
    };
  }, [assignmentId, childId, token, reload]);

  const deadlineMs = attempt?.deadline ? new Date(attempt.deadline).getTime() : null;
  const secondsLeft = deadlineMs == null ? null : Math.max(0, Math.floor((deadlineMs - (now + clockOffset)) / 1000));
  const timeUp = secondsLeft === 0;

  /** The server closed the attempt (time ran out there, or it was handed in
   *  from another tab): show the result instead of the questions. */
  const showServerResult = useCallback((message: string) => {
    toast(message);
    setPendingSubmit(false);
    setReload((n) => n + 1);
  }, []);

  const save = useCallback(async () => {
    if (!attempt || result || !dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveState('saving');
    try {
      await saveAnswers(attempt.attemptId, toPayload(attempt, answers), token);
      setSaveState('saved');
    } catch (err) {
      dirtyRef.current = true;
      if (isOffline(err)) setSaveState('offline');
      else if (errorStatus(err) === 409) showServerResult(err instanceof Error ? err.message : 'İmtahan bağlandı.');
      else setSaveState('idle');
    }
  }, [attempt, result, answers, token, showServerResult]);

  // Local backup at once; autosave to the server a moment after the last change.
  useEffect(() => {
    if (!attempt || result || timeUp) return;
    storeLocalDraft(attempt.attemptId, answers);
    if (!dirtyRef.current) return;
    const t = setTimeout(() => void save(), AUTOSAVE_DELAY);
    return () => clearTimeout(t);
  }, [answers, attempt, result, timeUp, save]);

  const submit = useCallback(async () => {
    if (!attempt || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    setConfirming(false);
    try {
      const r = await submitAttempt(attempt.attemptId, toPayload(attempt, answers), token);
      clearLocalDraft(attempt.attemptId);
      setPendingSubmit(false);
      setResult(r);
      if (r.status === 'graded' && r.resultsVisible && r.xpAwarded) {
        addXp(r.xpAwarded);
        setBurst([{ id: Date.now(), amount: r.xpAwarded }]);
        if (r.score != null && r.score >= r.maxScore * 0.8) bigCelebrate();
        else celebrate();
      } else if (!r.resultsVisible) {
        toast.success('Təhvil verildi! Nəticələr elan olunandan sonra görünəcək.');
      } else if (r.status === 'pending_review') {
        toast.success('Təhvil verildi! Müəllim açıq cavabları yoxlayandan sonra nəticə görünəcək.');
      }
    } catch (err) {
      if (isOffline(err)) {
        setPendingSubmit((already) => {
          if (!already) toast('İnternet yoxdur — bağlantı bərpa olunanda cavablar avtomatik təhvil veriləcək.');
          return true;
        });
      } else {
        toast.error(err instanceof Error ? err.message : 'Təhvil vermək alınmadı.');
      }
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }, [attempt, answers, token, addXp]);

  const submitRef = useRef(submit);
  const saveRef = useRef(save);
  useEffect(() => {
    submitRef.current = submit;
    saveRef.current = save;
  }, [submit, save]);

  // The countdown; when time's up, hand in what's there.
  useEffect(() => {
    if (deadlineMs == null || result) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (deadlineMs - (n + clockOffset) <= 0) {
        clearInterval(t);
        toast('Vaxt bitdi — cavablar təhvil verilir.');
        void submitRef.current();
      }
    }, 500);
    return () => clearInterval(t);
  }, [deadlineMs, result, clockOffset]);

  // A hand-in that failed offline: retry every few seconds and on reconnect.
  useEffect(() => {
    if (!pendingSubmit) return;
    const retry = () => void submitRef.current();
    const t = setInterval(retry, SUBMIT_RETRY);
    window.addEventListener('online', retry);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', retry);
    };
  }, [pendingSubmit]);

  // Back online: send the answers saved only on this device.
  useEffect(() => {
    const flush = () => void saveRef.current();
    window.addEventListener('online', flush);
    return () => window.removeEventListener('online', flush);
  }, []);

  // Exam panel: leaving the exam (another tab or app, or full screen) counts
  // as one exit, recorded on the server; the limit hands the exam in. A page
  // can't stop a child from switching away, only notice it. Blur, a hidden
  // tab and PrintScreen come from the screenshot shield below (one listener
  // set); leaving full screen is watched here.
  const watching = panel && !!attempt && !result;
  const attemptId = attempt?.attemptId;
  const away = useCallback(() => {
    if (!attemptId || awayRef.current) return;
    awayRef.current = true;
    setWarning(true);
    const next = violationsRef.current + 1;
    violationsRef.current = next;
    setViolations(next);
    recordViolation(attemptId, token)
      .then((r) => {
        violationsRef.current = r.violations;
        setViolations(r.violations);
        if (r.violations >= r.limit) {
          toast.error('İmtahan ekranından 3 dəfə çıxdın — imtahan təhvil verildi.');
          void submitRef.current();
        }
      })
      .catch(() => {
        // offline: the local count decides
        if (next >= VIOLATION_LIMIT) void submitRef.current();
      });
  }, [attemptId, token]);
  const back = useCallback(() => {
    if (!document.hidden && document.hasFocus()) awayRef.current = false;
  }, []);
  useEffect(() => {
    if (!watching) return;
    const onFullscreen = () => {
      if (!inFullscreen()) away();
      else back(); // back in full screen: the next exit counts again
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => document.removeEventListener('fullscreenchange', onFullscreen);
  }, [watching, away, back]);

  // Screenshot shield: white page from the start of an attempt until the
  // result, in both modes. Only the panel counts exits (the shortcut trigger,
  // e.g. Ctrl+P or Win+Shift, never counts).
  const shielded = useScreenshotShield(!!attempt && !result, {
    onAway: watching ? (reason) => reason !== 'shortcut' && away() : undefined,
    onBack: watching ? back : undefined,
  });

  // The exit warning is a modal: move focus into it (onto "İmtahana qayıt"
  // when it's there) so a keyboard user lands on the way back, and keep Tab
  // inside it (see onKeyDown on the overlay).
  const warningRef = useRef<HTMLDivElement>(null);
  const showWarning = watching && warning;
  useEffect(() => {
    if (!showWarning) return;
    const box = warningRef.current;
    (box?.querySelector<HTMLElement>('button') ?? box)?.focus();
  }, [showWarning]);

  // Leave full screen once the exam is over.
  useEffect(() => {
    if (panel && result) leaveFullscreen();
  }, [panel, result]);

  async function begin() {
    if (panel) enterFullscreen(); // inside the click, before the request
    setBusy(true);
    try {
      const a = await startAttempt(assignmentId, childId, token);
      // The server's autosave, with anything this device saved locally on top
      // (typed offline, so newer than what reached the server).
      const fromServer: Answers = {};
      for (const s of a.savedAnswers) fromServer[s.questionId] = { optionIds: s.optionIds ?? [], text: s.text ?? '' };
      const local = loadLocalDraft(a.attemptId);
      setClockOffset(new Date(a.serverTime).getTime() - Date.now());
      dirtyRef.current = !!local; // local answers may not have reached the server yet
      setAnswers({ ...fromServer, ...(local ?? {}) });
      setAttempt(a);
      setIndex(0);
      setSaveState('idle');
    } catch (err) {
      if (errorStatus(err) === 409) showServerResult(err instanceof Error ? err.message : 'İmtahan bağlanıb.');
      else toast.error(err instanceof Error ? err.message : 'Başlamaq alınmadı.');
    } finally {
      setBusy(false);
    }
  }

  function change(questionId: string, next: { optionIds: string[]; text: string }) {
    if (timeUp) return;
    dirtyRef.current = true;
    setAnswers((prev) => ({ ...prev, [questionId]: next }));
  }

  const q = attempt?.questions[index];
  const answered = (id: string) => {
    const a = answers[id];
    return !!a && (a.optionIds.length > 0 || a.text.trim() !== '');
  };
  const unanswered = attempt ? attempt.questions.filter((x) => !answered(x.id)).length : 0;

  function pick(optionId: string) {
    if (!q) return;
    const cur = answers[q.id]?.optionIds ?? [];
    const optionIds =
      q.type === 'single' ? [optionId] : cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId];
    change(q.id, { optionIds, text: '' });
  }

  const title = result?.examTitle ?? attempt?.title ?? info?.title ?? 'İmtahan';
  const taking = !!attempt && !result;
  const showBanner = taking && (!online || saveState === 'offline' || pendingSubmit);

  const timerChip =
    secondsLeft != null && !result ? (
      <span
        className={`flex items-center gap-2 rounded-full px-4 py-2 font-mono text-body font-bold tabular-nums ${
          secondsLeft <= 60 ? 'bg-error-tint text-error' : 'bg-surface-alt text-text-900'
        }`}
      >
        <Clock size={16} /> {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
      </span>
    ) : undefined;

  const page = (
    <>
      <ConnectionBanner
        show={showBanner}
        message={
          pendingSubmit
            ? 'İnternet yoxdur — cavabların saxlanılıb, bağlantı bərpa olunanda avtomatik təhvil veriləcək.'
            : 'İnternet yoxdur — cavabların bu cihazda saxlanılır, bağlantı bərpa olunanda göndəriləcək.'
        }
      />
      {!panel && <Topbar title={title} subtitle={info?.className ?? 'SİMART'} onMenuClick={openMenu} actions={timerChip} />}
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-8">
        {panel && <h1 className="font-display text-h3 font-semibold text-text-900">{title}</h1>}
        {!(panel && taking) && (
          <button
            type="button"
            onClick={() => navigate(panel ? '/imtahan-paneli' : '/imtahanlar')}
            className="press -my-2 flex min-h-11 items-center gap-2 self-start text-body-sm font-semibold text-text-700 hover:underline"
          >
            <ArrowLeft size={15} /> İmtahanlar
          </button>
        )}

        {error && !attempt ? (
          <Card padding="lg">
            <ErrorState message={error} onRetry={() => setReload((n) => n + 1)} />
          </Card>
        ) : result ? (
          <>
            <Card padding="lg" className="relative flex flex-col items-center gap-3 text-center">
              {result.status === 'graded' && result.resultsVisible ? (
                <>
                  <CheckCircle2 size={44} className="text-success" />
                  <p className="font-display text-h2 font-bold tabular-nums text-text-900">
                    {formatScore(result.score)} / {result.maxScore}
                  </p>
                  <p className="text-body text-text-700">
                    {result.xpAwarded != null && <span className="font-semibold">+{result.xpAwarded} XP qazandın! </span>}
                    {result.score != null && result.score >= result.maxScore * 0.8 ? 'Əla nəticə! 🎉' : 'Yaxşı iş, davam et!'}
                  </p>
                </>
              ) : (
                <>
                  <Hourglass size={40} className="text-sand-text" />
                  <p className="font-display text-h3 font-semibold text-text-900">Təhvil verildi</p>
                  <p className="max-w-md text-body text-text-700">
                    {result.resultsVisible
                      ? 'Müəllim açıq suallardakı cavablarını yoxlayandan sonra yekun bal və XP burada görünəcək.'
                      : 'Bal, düzgün cavablar və XP nəticələr rəsmi elan olunandan sonra burada görünəcək.'}
                  </p>
                </>
              )}
              <p className="text-caption text-text-500">Təhvil: {formatDateTime(result.submittedAt)}</p>
              <XpBurst items={burst} onDone={() => setBurst([])} />
            </Card>
            <AttemptReview result={result} />
          </>
        ) : !attempt ? (
          info ? (
            <Card padding="lg" className="flex flex-col gap-4">
              <h2 className="font-display text-h3 font-semibold text-text-900">{info.title}</h2>
              {info.description && <p className="text-body text-text-700">{info.description}</p>}
              <ul className="flex flex-col gap-1.5 text-body-sm text-text-700">
                <li>• {info.questionCount} sual, cəmi {info.maxScore} bal</li>
                <li>• {info.timeLimitMinutes ? `${info.timeLimitMinutes} dəqiqə vaxtın var — başlayandan sonra saat işləyir` : 'Vaxt limiti yoxdur'}</li>
                {info.startsAt && <li>• Başlama vaxtı: {formatDateTime(info.startsAt)}</li>}
                {info.dueAt && <li>• Son tarix: {formatDateTime(info.dueAt)}</li>}
                <li>• İmtahanı bir dəfə təhvil vermək olar</li>
                <li>• Cavabların avtomatik yadda saxlanılır — internet kəsilsə belə itməz</li>
              </ul>
              {info.status === 'upcoming' && info.startsAt && info.startsInMs != null && (
                <StartCountdown
                  big
                  startsAt={info.startsAt}
                  startsInMs={info.startsInMs}
                  receivedAt={infoAt}
                  onOpen={() => setReload((n) => n + 1)}
                />
              )}
              <Button type="button" onClick={begin} loading={busy} disabled={info.status === 'upcoming'} size="lg">
                {info.status === 'in_progress' ? 'Davam et' : 'Başla'} <ArrowRight size={18} />
              </Button>
            </Card>
          ) : (
            <LoadingState />
          )
        ) : q ? (
          <>
            <div className="flex items-center gap-3">
              <span className="shrink-0 text-body-sm font-semibold tabular-nums text-text-700">
                {index + 1} / {attempt.questions.length}
              </span>
              <ProgressBar percent={((index + 1) / attempt.questions.length) * 100} />
              <span className="flex shrink-0 items-center gap-1 text-caption text-text-500" aria-live="polite">
                {saveState === 'saving' && (
                  <>
                    <Loader2 size={12} className="animate-spin" /> Saxlanılır…
                  </>
                )}
                {saveState === 'saved' && (
                  <>
                    <Check size={12} /> Yadda saxlanıldı
                  </>
                )}
                {saveState === 'offline' && (
                  <>
                    <CloudOff size={12} /> Cihazda saxlanılıb
                  </>
                )}
              </span>
            </div>
            {timeUp && (
              <p className="rounded-md bg-sand-tint p-3 text-center text-body-sm font-semibold text-sand-text">
                Vaxt bitdi — cavabların təhvil verilir{pendingSubmit ? ' (bağlantı gözlənilir)' : ''}.
              </p>
            )}
            <motion.div key={q.id} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}>
              <Card padding="lg" className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-display text-h3 font-semibold text-text-900">{q.text}</h2>
                  <span className="shrink-0 rounded-full bg-surface-alt px-3 py-1 text-caption font-bold text-text-700">{q.points} bal</span>
                </div>
                {q.type === 'multiple' && <p className="text-body-sm text-text-500">Bir neçə düzgün cavab ola bilər — hamısını seç.</p>}
                {q.type === 'open' ? (
                  <textarea
                    value={answers[q.id]?.text ?? ''}
                    onChange={(e) => change(q.id, { optionIds: [], text: e.target.value })}
                    placeholder="Cavabını bura yaz..."
                    rows={6}
                    maxLength={5000}
                    disabled={timeUp}
                    aria-label="Cavabın"
                    className="w-full rounded-md border border-border bg-surface p-4 text-body text-text-900 outline-none transition-[border-color,box-shadow] duration-[140ms] ease-out placeholder:text-text-400 focus:border-primary focus:shadow-[var(--ring)] disabled:opacity-60"
                  />
                ) : (
                  <div className="flex flex-col gap-2">
                    {q.options.map((o) => {
                      const selected = answers[q.id]?.optionIds.includes(o.id) ?? false;
                      return (
                        <button
                          key={o.id}
                          type="button"
                          role={q.type === 'single' ? 'radio' : 'checkbox'}
                          aria-checked={selected}
                          onClick={() => pick(o.id)}
                          disabled={timeUp}
                          className={`press focus-ring flex items-center gap-3 rounded-md border-2 p-4 text-left text-body transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                            selected ? 'border-primary bg-surface-alt font-semibold text-text-900' : 'border-border text-text-700 hover:border-text-400'
                          }`}
                        >
                          <span
                            className={`flex size-6 shrink-0 items-center justify-center border-2 ${q.type === 'single' ? 'rounded-full' : 'rounded-sm'} ${
                              selected ? 'border-primary bg-primary text-white' : 'border-border'
                            }`}
                          >
                            {selected && <Check size={14} strokeWidth={3} aria-hidden />}
                          </span>
                          {o.text}
                        </button>
                      );
                    })}
                  </div>
                )}
              </Card>
            </motion.div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button type="button" variant="outline" onClick={() => setIndex((i) => i - 1)} disabled={index === 0}>
                <ArrowLeft size={16} /> Əvvəlki
              </Button>
              <div className="flex flex-wrap justify-center gap-1.5">
                {attempt.questions.map((x, i) => (
                  <button
                    key={x.id}
                    type="button"
                    onClick={() => setIndex(i)}
                    aria-label={`Sual ${i + 1}`}
                    aria-current={i === index ? 'step' : undefined}
                    className={`press size-9 rounded-full text-caption font-bold tabular-nums ${
                      i === index ? 'bg-primary text-white' : answered(x.id) ? 'bg-success-tint text-success' : 'bg-surface-alt text-text-500'
                    }`}
                  >
                    {i + 1}
                  </button>
                ))}
              </div>
              {index < attempt.questions.length - 1 ? (
                <Button type="button" onClick={() => setIndex((i) => i + 1)}>
                  Növbəti <ArrowRight size={16} />
                </Button>
              ) : (
                <Button type="button" variant="success" onClick={() => setConfirming(true)} disabled={busy} loading={pendingSubmit}>
                  <Send size={16} /> Təhvil ver
                </Button>
              )}
            </div>
          </>
        ) : null}
      </div>

      <Modal open={confirming} onClose={() => setConfirming(false)} title="Təhvil vermək?">
        <p className="text-body text-text-700">
          {unanswered > 0 ? `${unanswered} sual cavabsız qalıb. ` : 'Bütün suallara cavab verdin. '}
          Təhvil verəndən sonra cavabları dəyişmək olmaz.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button type="button" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
            Geri qayıt
          </Button>
          <Button type="button" variant="success" onClick={() => void submit()} loading={busy}>
            Təhvil ver
          </Button>
        </div>
      </Modal>

      {showWarning && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-navy-950/90 p-6 text-center backdrop-blur-sm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="exam-exit-title"
          onKeyDown={(e) => {
            // One control at most inside: Tab never leaves the warning.
            if (e.key === 'Tab') {
              e.preventDefault();
              warningRef.current?.querySelector<HTMLElement>('button')?.focus();
            }
          }}
        >
          <div ref={warningRef} tabIndex={-1} className="flex max-w-md flex-col items-center gap-4 rounded-2xl bg-surface p-8 shadow-float outline-none">
            <ShieldAlert size={48} className="text-error" aria-hidden />
            <h2 id="exam-exit-title" className="font-display text-h3 font-semibold text-text-900">
              İmtahan ekranından çıxdın ({violations}/{VIOLATION_LIMIT})
            </h2>
            <p className="text-body text-text-700">
              İmtahan zamanı başqa tab və ya proqrama keçmək, tam ekrandan çıxmaq olmaz.
              {violations < VIOLATION_LIMIT
                ? ` Daha ${VIOLATION_LIMIT - violations} dəfə çıxsan, imtahan avtomatik təhvil veriləcək.`
                : ' İmtahan təhvil verilir.'}
            </p>
            {violations < VIOLATION_LIMIT && (
              <Button
                type="button"
                size="lg"
                onClick={() => {
                  enterFullscreen();
                  awayRef.current = false;
                  setWarning(false);
                }}
              >
                <Maximize size={18} /> İmtahana qayıt
              </Button>
            )}
          </div>
        </div>
      )}

      {!!attempt && !result && (
        <ScreenshotShield shielded={shielded} message="İmtahana qayıtmaq üçün bu pəncərəyə klikləyin" />
      )}
    </>
  );

  return panel ? (
    <ExamPanelShell childName={child?.name} childAvatar={child?.avatar} actions={timerChip}>
      {page}
    </ExamPanelShell>
  ) : (
    <AppShell>{page}</AppShell>
  );
}
