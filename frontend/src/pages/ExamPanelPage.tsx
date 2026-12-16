import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { CalendarClock, ChevronRight, Clock, Hourglass, LogOut, Maximize, Trophy, Users } from 'lucide-react';
import ExamPanelShell from '../components/ExamPanelShell';
import ThemeAvatar from '../components/illustrations/ThemeAvatar';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import PinPad from '../components/ui/PinPad';
import StartCountdown from '../components/exam/StartCountdown';
import { useAppStore, type ChildProfile } from '../store/useAppStore';
import { childExams, formatDateTime, formatScore, STATUS_LABEL, type ChildExam } from '../lib/examService';

/** The child chosen in the exam panel on this tab (a refresh keeps it). The
 *  same key is read by PanelExamRoute in routes/Guards.tsx. */
const PANEL_CHILD_KEY = 'simart-exam-panel-child';

const GROUPS: { key: string; title: string; match: (e: ChildExam) => boolean }[] = [
  { key: 'open', title: 'İndi yazıla bilər', match: (e) => e.status === 'new' || e.status === 'in_progress' },
  { key: 'upcoming', title: 'Gələcək imtahanlar', match: (e) => e.status === 'upcoming' },
  { key: 'done', title: 'Təhvil verilənlər', match: (e) => e.status === 'pending_review' || e.status === 'graded' },
  { key: 'expired', title: 'Vaxtı keçənlər', match: (e) => e.status === 'expired' },
];

function readPanelChild(): string | null {
  try {
    return sessionStorage.getItem(PANEL_CHILD_KEY);
  } catch {
    return null;
  }
}

function writePanelChild(localId: string | null) {
  try {
    if (localId) sessionStorage.setItem(PANEL_CHILD_KEY, localId);
    else sessionStorage.removeItem(PANEL_CHILD_KEY);
  } catch {
    /* ignore */
  }
}

/** /imtahan-paneli — SİMART's own (admin) exams, taken full screen.
 *  The family logs in as usual (the device may already be signed in), the
 *  child picks their profile (with their PIN if they have one), then sees
 *  only the admin's exams. Teachers' class exams stay in the family app. */
export default function ExamPanelPage() {
  const navigate = useNavigate();
  const parent = useAppStore((s) => s.parent);
  const children = useAppStore((s) => s.children);
  const setActiveChildId = useAppStore((s) => s.setActiveChildId);
  const verifyChildPinAsync = useAppStore((s) => s.verifyChildPinAsync);
  const backendChildren = children.filter((c) => !!c.childId);

  const [chosenId, setChosenId] = useState<string | null>(() => readPanelChild());
  const [pinFor, setPinFor] = useState<ChildProfile | null>(null);
  const chosen = backendChildren.find((c) => c.localId === chosenId) ?? null;

  if (!parent) return <Navigate to="/giris?next=/imtahan-paneli" replace />;

  function enter(c: ChildProfile) {
    writePanelChild(c.localId);
    setActiveChildId(c.localId);
    setChosenId(c.localId);
    setPinFor(null);
  }

  function pick(c: ChildProfile) {
    if (c.hasPin) setPinFor(c);
    else enter(c);
  }

  function switchChild() {
    writePanelChild(null);
    setChosenId(null);
  }

  return (
    <ExamPanelShell
      childName={chosen?.name}
      childAvatar={chosen?.avatar}
      actions={
        <>
          {chosen && (
            <Button size="sm" variant="outline" onClick={switchChild}>
              <Users size={14} /> Uşağı dəyiş
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              writePanelChild(null);
              navigate('/daxil-ol');
            }}
          >
            <LogOut size={14} /> Çıxış
          </Button>
        </>
      }
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-8">
        {!chosen ? (
          <Card padding="lg" className="flex flex-col gap-5">
            <div className="text-center">
              <h1 className="font-display text-h3 font-semibold text-text-900">Kim imtahan verir?</h1>
              <p className="mt-1 text-body-sm text-text-500">Profilini seç</p>
            </div>
            {backendChildren.length === 0 ? (
              <p className="text-center text-body text-text-700">
                Hesabda qeydiyyatlı uşaq profili yoxdur. Əvvəlcə "Ailə paneli"ndə uşaq əlavə edin.
              </p>
            ) : pinFor ? (
              <div className="flex flex-col items-center gap-4">
                <p className="text-body text-text-700">{pinFor.name}, PIN-ini daxil et</p>
                <PinPad
                  length={4}
                  dark={false}
                  onComplete={async (value) => {
                    const ok = await verifyChildPinAsync(pinFor.childId!, value).catch(() => false);
                    if (ok) enter(pinFor);
                    return ok;
                  }}
                />
                <button type="button" onClick={() => setPinFor(null)} className="press min-h-11 px-3 text-body-sm font-semibold text-text-500 hover:underline">
                  Geri
                </button>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {backendChildren.map((c) => (
                  <button
                    key={c.localId}
                    type="button"
                    onClick={() => pick(c)}
                    className="press flex items-center gap-3 rounded-md border-2 border-border p-4 text-left transition-colors hover:border-primary"
                  >
                    <span className="flex size-12 items-center justify-center overflow-hidden rounded-full bg-surface-alt text-2xl">
                      <ThemeAvatar emoji={c.avatar} />
                    </span>
                    <span className="flex-1 font-semibold text-text-900">{c.name}</span>
                    <ChevronRight size={18} className="text-text-400" />
                  </button>
                ))}
              </div>
            )}
          </Card>
        ) : (
          <ExamList child={chosen} token={parent.token ?? ''} onOpen={(id) => navigate(`/imtahan-paneli/${id}`)} />
        )}
      </div>
    </ExamPanelShell>
  );
}

function ExamList({ child, token, onOpen }: { child: ChildProfile; token: string; onOpen: (assignmentId: string) => void }) {
  const [exams, setExams] = useState<ChildExam[] | null>(null);
  const [error, setError] = useState('');
  const [receivedAt, setReceivedAt] = useState(0); // when `exams` arrived (for start countdowns)
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!child.childId) return;
    let cancelled = false;
    childExams(child.childId, token, 'admin')
      .then((list) => {
        if (cancelled) return;
        setExams(list);
        setReceivedAt(Date.now());
      })
      .catch((err) => !cancelled && setError(isOffline(err) ? (err as Error).message : 'İmtahanlar yüklənmədi.'));
    return () => {
      cancelled = true;
    };
  }, [child.childId, token, reload]);

  return (
    <>
      <div className="flex items-start gap-3 rounded-md bg-sand-tint p-4 text-body-sm text-sand-text">
        <Maximize size={18} className="mt-0.5 shrink-0" />
        <span>
          İmtahan tam ekranda açılır. Başqa tab və ya proqrama keçsən, ya da tam ekrandan çıxsan xəbərdarlıq ediləcək —
          <b> 3-cü dəfə imtahan avtomatik təhvil veriləcək.</b> Cavabların avtomatik yadda saxlanılır.
        </span>
      </div>
      {error ? (
        <Card padding="lg">
          <ErrorState
            message={error}
            onRetry={() => {
              setError('');
              setReload((n) => n + 1);
            }}
          />
        </Card>
      ) : exams === null ? (
        <LoadingState />
      ) : exams.length === 0 ? (
        <Card padding="lg" className="text-center">
          <p className="font-display text-body-lg font-semibold text-text-900">Hələ imtahan yoxdur</p>
          <p className="mt-1 text-body-sm text-text-500">SİMART yeni imtahan təyin edəndə burada görünəcək.</p>
        </Card>
      ) : (
        GROUPS.map((g) => {
          const list = exams.filter(g.match);
          if (list.length === 0) return null;
          return (
            <section key={g.key} className="flex flex-col gap-3">
              <h2 className="font-display text-body-lg font-semibold text-text-900">{g.title}</h2>
              {list.map((e) => {
                const locked = e.status === 'expired' || e.status === 'upcoming';
                return (
                  <button
                    key={e.assignmentId}
                    type="button"
                    onClick={() => !locked && onOpen(e.assignmentId)}
                    disabled={locked}
                    className={`press rounded-md text-left disabled:cursor-not-allowed ${e.status === 'expired' ? 'disabled:opacity-60' : ''}`}
                  >
                    <Card padding="md" className="flex items-center gap-4 transition-shadow hover:shadow-float">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-text-900">{e.title}</p>
                          <Badge tone={e.status === 'graded' ? 'green' : e.status === 'pending_review' ? 'amber' : 'purple'}>
                            {e.status === 'graded' && !e.resultsVisible ? 'Təhvil verilib' : STATUS_LABEL[e.status]}
                          </Badge>
                        </div>
                        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-500">
                          <span>{e.questionCount} sual</span>
                          {e.timeLimitMinutes && (
                            <span className="flex items-center gap-1">
                              <Clock size={12} /> {e.timeLimitMinutes} dəq
                            </span>
                          )}
                          {e.status === 'upcoming' && e.startsAt && e.startsInMs != null && (
                            <StartCountdown
                              startsAt={e.startsAt}
                              startsInMs={e.startsInMs}
                              receivedAt={receivedAt}
                              onOpen={() => setReload((n) => n + 1)}
                            />
                          )}
                          {e.dueAt && e.status !== 'graded' && (
                            <span className="flex items-center gap-1">
                              <CalendarClock size={12} /> {formatDateTime(e.dueAt)}
                            </span>
                          )}
                          {e.status === 'graded' && e.resultsVisible && (
                            <span className="flex items-center gap-1 font-semibold text-text-900">
                              <Trophy size={12} /> <span className="tabular-nums">{formatScore(e.score)} / {e.maxScore} · +{e.xpAwarded} XP</span>
                            </span>
                          )}
                          {(e.status === 'pending_review' || (e.status === 'graded' && !e.resultsVisible)) && (
                            <span className="flex items-center gap-1">
                              <Hourglass size={12} /> {e.status === 'pending_review' ? 'Yoxlanılır' : 'Nəticələr elan olunandan sonra görünəcək'}
                            </span>
                          )}
                        </p>
                      </div>
                      {!locked && <ChevronRight size={18} className="shrink-0 text-text-400" />}
                    </Card>
                  </button>
                );
              })}
            </section>
          );
        })
      )}
    </>
  );
}
