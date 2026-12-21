import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { CalendarClock, ChevronRight, Clock, GraduationCap, Hourglass, LogOut, Maximize, Trophy } from 'lucide-react';
import ExamPanelShell from '../components/ExamPanelShell';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import familyAuth from '../data/familyAuth.json';
import StartCountdown from '../components/exam/StartCountdown';
import { useAppStore, useFamilySession, type ChildProfile } from '../store/useAppStore';
import { childExams, formatDateTime, formatScore, STATUS_LABEL, type ChildExam } from '../lib/examService';

/** The key PanelExamRoute (routes/Guards.tsx) used for a parent's picked
 *  child before the panel became child-only; cleared on entry so an old
 *  pick can't linger on a shared device. */
const PANEL_CHILD_KEY = 'simart-exam-panel-child';

const GROUPS: { key: string; title: string; match: (e: ChildExam) => boolean }[] = [
  { key: 'open', title: 'İndi yazıla bilər', match: (e) => e.status === 'new' || e.status === 'in_progress' },
  { key: 'upcoming', title: 'Gələcək imtahanlar', match: (e) => e.status === 'upcoming' },
  { key: 'done', title: 'Təhvil verilənlər', match: (e) => e.status === 'pending_review' || e.status === 'graded' },
  { key: 'expired', title: 'Vaxtı keçənlər', match: (e) => e.status === 'expired' },
];

const gateCopy = familyAuth.examPanel.gate;

/** /imtahan-paneli — SİMART's own (admin) exams, taken full screen.
 *  Child accounts only: a child logs in with their own account (the device
 *  may already be signed in) and sees only the admin's exams. A parent
 *  session gets a card that explains this instead. Teachers' class exams
 *  stay in the family app. */
export default function ExamPanelPage() {
  const navigate = useNavigate();
  const parent = useAppStore((s) => s.parent);
  const session = useFamilySession();
  const isChildAccount = useAppStore((s) => !!s.childAccount);
  const children = useAppStore((s) => s.children);
  const chosen = isChildAccount ? (children.find((c) => !!c.childId) ?? null) : null;

  useEffect(() => {
    try {
      sessionStorage.removeItem(PANEL_CHILD_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  if (!isChildAccount && !parent) return <Navigate to="/giris?next=/imtahan-paneli" replace />;

  return (
    <ExamPanelShell
      childName={chosen?.name}
      childAvatar={chosen?.avatar}
      actions={
        <Button size="sm" variant="ghost" onClick={() => navigate('/daxil-ol')}>
          <LogOut size={14} /> Paneldən çıx
        </Button>
      }
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-8">
        {!isChildAccount ? (
          <ParentGate />
        ) : chosen ? (
          <ExamList child={chosen} token={session?.token ?? ''} onOpen={(id) => navigate(`/imtahan-paneli/${id}`)} />
        ) : (
          <LoadingState />
        )}
      </div>
    </ExamPanelShell>
  );
}

/** A parent session opened the panel: it's for child accounts only. The
 *  parent can sign out of this device (after a confirm) and log in with
 *  the child's account, or go back. */
function ParentGate() {
  const navigate = useNavigate();
  const resetAll = useAppStore((s) => s.resetAll);
  const [confirm, setConfirm] = useState(false);

  function switchToChild() {
    setConfirm(false);
    // Leave first: clearing the session while still here would redirect to
    // the plain login before this navigate runs.
    navigate('/giris?next=/imtahan-paneli', { replace: true });
    resetAll();
  }

  return (
    <Card padding="lg" className="flex flex-col items-center gap-4 text-center">
      <span className="flex size-14 items-center justify-center rounded-full bg-primary/10 text-primary">
        <GraduationCap size={26} aria-hidden />
      </span>
      <h1 className="font-display text-h3 font-semibold text-text-900">{gateCopy.title}</h1>
      <p className="max-w-md text-body-sm text-text-500">{gateCopy.body}</p>
      <div className="mt-1 flex w-full flex-col gap-2 sm:w-auto sm:flex-row-reverse">
        <Button onClick={() => setConfirm(true)}>{gateCopy.switch}</Button>
        <Button variant="outline" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/daxil-ol'))}>
          {gateCopy.back}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={switchToChild}
        title={gateCopy.confirmTitle}
        text={gateCopy.confirmBody}
        confirmLabel={gateCopy.confirmCta}
      />
    </Card>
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
