import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarClock, ChevronRight, Clock, Hourglass, Trophy } from 'lucide-react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import Card from '../components/ui/Card';
import Badge from '../components/ui/Badge';
import IconTile from '../components/ui/IconTile';
import StartCountdown from '../components/exam/StartCountdown';
import ChildClassJoin from '../components/exam/ChildClassJoin';
import { Icon } from '../lib/icons';
import { useActiveChild, useFamilySession } from '../store/useAppStore';
import { childExams, formatDateTime, formatScore, STATUS_LABEL, type ChildExam } from '../lib/examService';

const GROUPS: { key: string; title: string; match: (e: ChildExam) => boolean }[] = [
  { key: 'upcoming', title: 'Gələcək imtahanlar', match: (e) => e.status === 'upcoming' },
  { key: 'todo', title: 'Yazılacaq imtahanlar', match: (e) => e.status === 'new' || e.status === 'in_progress' },
  { key: 'review', title: 'Yoxlanılır', match: (e) => e.status === 'pending_review' },
  { key: 'done', title: 'Nəticələr', match: (e) => e.status === 'graded' },
  { key: 'expired', title: 'Vaxtı keçənlər', match: (e) => e.status === 'expired' },
];

/** /imtahanlar — the child's assigned exams: from their classes and the
 *  admin's all-children exams. */
export default function ExamsPage() {
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const session = useFamilySession();
  const child = useActiveChild();
  const childId = child?.childId;
  const token = session?.token;
  const [exams, setExams] = useState<ChildExam[] | null>(null);
  const [error, setError] = useState('');
  const [receivedAt, setReceivedAt] = useState(0); // when `exams` arrived (for start countdowns)
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!childId || !token) return;
    let cancelled = false;
    childExams(childId, token, 'class')
      .then((list) => {
        if (cancelled) return;
        setExams(list);
        setReceivedAt(Date.now());
      })
      .catch((err) => !cancelled && setError(isOffline(err) ? err.message : 'İmtahanlar yüklənmədi.'));
    return () => {
      cancelled = true;
    };
  }, [childId, token, reload]);

  return (
    <AppShell>
      <Topbar title="İmtahanlar" subtitle="Müəllimlərinin və SİMART-ın imtahanları" onMenuClick={openMenu} />
      <div className="flex flex-col gap-6 p-4 sm:p-8">
        {session?.kind === 'child' && childId && token && (
          <ChildClassJoin childId={childId} token={token} onJoined={() => setReload((n) => n + 1)} />
        )}
        {!childId || !token ? (
          <Card padding="lg" className="text-center text-body text-text-700">
            İmtahanlar qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə daxil olun.
          </Card>
        ) : error ? (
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
          <Card padding="lg" className="flex flex-col items-center gap-3 text-center">
            <IconTile icon={<Icon name="exam" size={24} />} tint="purple-100" size="lg" />
            <p className="font-display text-body-lg font-semibold text-text-900">Hələ imtahan yoxdur</p>
            <p className="max-w-md text-body-sm text-text-500">
              {session?.kind === 'child'
                ? 'Sinfə qoşulanda sinfin imtahanları burada görünəcək.'
                : 'Müəllimin sinif kodunu valideyn "Tənzimləmələr" bölməsində daxil edəndə, sinfin imtahanları burada görünəcək.'}
            </p>
          </Card>
        ) : (
          GROUPS.map((g) => {
            const list = exams.filter(g.match);
            if (list.length === 0) return null;
            return (
              <section key={g.key} className="flex flex-col gap-3">
                <h2 className="font-display text-body-lg font-semibold text-text-900">{g.title}</h2>
                <div className="grid gap-3 lg:grid-cols-2">
                  {list.map((e) => {
                    const locked = e.status === 'expired' || e.status === 'upcoming';
                    return (
                      <button
                        key={e.assignmentId}
                        type="button"
                        onClick={() => !locked && navigate(`/imtahanlar/${e.assignmentId}`)}
                        disabled={locked}
                        className={`press rounded-md text-left disabled:cursor-not-allowed ${e.status === 'expired' ? 'disabled:opacity-60' : ''}`}
                      >
                        <Card padding="md" className="flex items-center gap-4 transition-shadow hover:shadow-float">
                          <IconTile icon={<Icon name={e.status === 'graded' ? 'trophy' : 'exam'} size={20} />} tint={e.status === 'graded' ? 'amber-100' : 'purple-100'} size="md" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="truncate font-semibold text-text-900">{e.title}</p>
                              <Badge tone={e.status === 'graded' ? 'green' : e.status === 'pending_review' ? 'amber' : 'purple'}>
                                {STATUS_LABEL[e.status]}
                              </Badge>
                            </div>
                            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-text-500">
                              <span>{e.className ?? 'SİMART'}</span>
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
                              {e.status === 'pending_review' && (
                                <span className="flex items-center gap-1">
                                  <Hourglass size={12} /> Müəllim yoxlayır
                                </span>
                              )}
                              {e.status === 'graded' && !e.resultsVisible && (
                                <span className="flex items-center gap-1">
                                  <Hourglass size={12} /> Nəticələr elan olunandan sonra görünəcək
                                </span>
                              )}
                            </p>
                          </div>
                          {!locked && <ChevronRight size={18} aria-hidden className="shrink-0 text-text-400" />}
                        </Card>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </AppShell>
  );
}
