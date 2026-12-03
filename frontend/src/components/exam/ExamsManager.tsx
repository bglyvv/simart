import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarChart3, Copy, EyeOff, Lock, Megaphone, Pencil, Play, Plus, Send, SkipForward, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import Button from '../ui/Button';
import Card from '../ui/Card';
import Badge from '../ui/Badge';
import Modal from '../ui/Modal';
import ExamEditor from './ExamEditor';
import AssignModal from './AssignModal';
import ResultsModal from './ResultsModal';
import {
  copyExam,
  deleteExam,
  formatDateTime,
  getExam,
  listExams,
  publishExam,
  releaseResults,
  type ExamDetail,
  type ExamKind,
  type ExamSummary,
} from '../../lib/examService';
import { createSession, pastSessions, type PastSession } from '../../lib/quizService';

/** The exam or quiz list for one author (admin or teacher) with every action:
 *  create/edit, publish, assign, results, copy, delete, and for quizzes
 *  "start live" plus past games. */
export default function ExamsManager({
  kind,
  role,
  token,
  hostPath,
}: {
  kind: ExamKind;
  role: 'admin' | 'teacher';
  token: string;
  /** Where the live host screen for a session lives. */
  hostPath: (sessionId: string) => string;
}) {
  const navigate = useNavigate();
  const [exams, setExams] = useState<ExamSummary[] | null>(null);
  const [editing, setEditing] = useState<ExamDetail | null | 'new'>(null);
  const [assigning, setAssigning] = useState<ExamSummary | null>(null);
  const [results, setResults] = useState<ExamSummary | null>(null);
  const [deleting, setDeleting] = useState<ExamSummary | null>(null);
  const [releasing, setReleasing] = useState<ExamSummary | null>(null);
  const [past, setPast] = useState<PastSession[]>([]);
  const [busy, setBusy] = useState('');
  const isQuiz = kind === 'quiz';

  const load = useCallback(() => {
    listExams(token, kind)
      .then(setExams)
      .catch((err) => {
        setExams([]);
        toast.error(err.message);
      });
    if (isQuiz) pastSessions(token).then(setPast).catch(() => setPast([]));
  }, [token, kind, isQuiz]);

  useEffect(load, [load]);

  async function edit(e: ExamSummary) {
    try {
      setEditing(await getExam(e.id, token));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Açmaq alınmadı.');
    }
  }

  async function run(key: string, action: () => Promise<unknown>, success: string) {
    setBusy(key);
    try {
      await action();
      toast.success(success);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Əməliyyat uğursuz oldu.');
    } finally {
      setBusy('');
    }
  }

  async function startLive(e: ExamSummary) {
    setBusy(`live-${e.id}`);
    try {
      const s = await createSession(e.id, token);
      navigate(hostPath(s.sessionId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Başlatmaq alınmadı.');
      setBusy('');
    }
  }

  const noun = isQuiz ? 'viktorina' : 'imtahan';

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-sm text-text-500">
          {isQuiz
            ? 'Viktorinanı canlı başladın: uşaqlar ekrandakı QR kodu skan edib və ya PIN yazıb hesabsız qoşulur.'
            : role === 'teacher'
              ? 'İmtahanı dərc edin, sonra sinfinizə təyin edin. Açıq sualları "Qiymətləndirmə" bölməsində yoxlayırsınız.'
              : 'İmtahanı dərc edin, sonra bütün uşaqlara (istəsəniz yaş aralığı ilə) təyin edin.'}
        </p>
        <Button onClick={() => setEditing('new')}>
          <Plus size={16} /> Yeni {noun}
        </Button>
      </div>

      {exams === null ? (
        <p className="text-body-sm text-text-500">Yüklənir...</p>
      ) : exams.length === 0 ? (
        <Card padding="lg" className="text-center">
          <p className="text-body text-text-700">Hələ {noun} yoxdur.</p>
          <p className="mt-1 text-body-sm text-text-500">"Yeni {noun}" düyməsi ilə ilkini yaradın.</p>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {exams.map((e) => (
            <Card key={e.id} padding="lg" className="flex flex-col gap-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-display text-body-lg font-semibold text-text-900">{e.title}</h3>
                  <p className="text-caption text-text-500">
                    {e.questionCount} sual
                    {!isQuiz && ` · ${e.maxScore} bal`}
                    {e.timeLimitMinutes ? ` · ${e.timeLimitMinutes} dəq` : ''} · Yeniləndi {formatDateTime(e.updatedAt)}
                  </p>
                </div>
                {!isQuiz && <Badge tone={e.status === 'published' ? 'green' : 'amber'}>{e.status === 'published' ? 'Dərc olunub' : 'Qaralama'}</Badge>}
              </div>
              {e.description && <p className="line-clamp-2 text-body-sm text-text-700">{e.description}</p>}
              {e.locked && (
                <p className="flex items-center gap-1.5 text-caption text-text-500">
                  <Lock size={12} /> Başlanılıb — suallar kilidlidir
                </p>
              )}
              {!isQuiz && !e.showResultsImmediately && (
                <p className="flex items-center gap-1.5 text-caption text-text-500">
                  {e.resultsReleasedAt ? (
                    <>
                      <Megaphone size={12} /> Nəticələr elan olunub ({formatDateTime(e.resultsReleasedAt)})
                    </>
                  ) : (
                    <>
                      <EyeOff size={12} /> Nəticələr uşaqlardan gizlidir
                    </>
                  )}
                </p>
              )}
              {isQuiz && e.quizAutoAdvance && (
                <p className="flex items-center gap-1.5 text-caption text-text-500">
                  <SkipForward size={12} /> Vaxt bitəndə avtomatik növbəti suala keçir
                </p>
              )}
              {isQuiz && (!e.quizRevealEach || !e.quizRevealEnd) && (
                <p className="flex items-center gap-1.5 text-caption text-text-500">
                  <EyeOff size={12} />
                  {!e.quizRevealEach && !e.quizRevealEnd
                    ? 'Cavablar oyun boyu və sonda gizli (siz elan edirsiniz)'
                    : !e.quizRevealEach
                      ? 'Cavablar oyun boyu gizli, sonda görünür'
                      : 'Sonda nəticələri siz elan edirsiniz'}
                </p>
              )}
              <div className="mt-auto flex flex-wrap gap-2">
                {isQuiz && (
                  <Button size="sm" onClick={() => startLive(e)} disabled={busy === `live-${e.id}`}>
                    <Play size={14} /> Canlı başlat
                  </Button>
                )}
                {!isQuiz && e.status === 'draft' && (
                  <Button size="sm" onClick={() => run(`pub-${e.id}`, () => publishExam(e.id, token), 'Dərc olundu.')} disabled={busy === `pub-${e.id}`}>
                    <Send size={14} /> Dərc et
                  </Button>
                )}
                {!isQuiz && e.status === 'published' && (
                  <Button size="sm" variant="secondary" onClick={() => setAssigning(e)}>
                    <Users size={14} /> Təyin et{e.assignmentCount ? ` (${e.assignmentCount})` : ''}
                  </Button>
                )}
                {!isQuiz && e.status === 'published' && (
                  <Button size="sm" variant="secondary" onClick={() => setResults(e)}>
                    <BarChart3 size={14} /> Nəticələr
                  </Button>
                )}
                {!isQuiz && e.status === 'published' && !e.showResultsImmediately && !e.resultsReleasedAt && (
                  <Button size="sm" onClick={() => setReleasing(e)}>
                    <Megaphone size={14} /> Nəticələri elan et
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => edit(e)}>
                  <Pencil size={14} /> Redaktə
                </Button>
                <Button size="sm" variant="ghost" onClick={() => run(`copy-${e.id}`, () => copyExam(e.id, token), 'Nüsxə yaradıldı.')} disabled={busy === `copy-${e.id}`}>
                  <Copy size={14} /> Kopyala
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleting(e)} aria-label="Sil">
                  <Trash2 size={14} className="text-error" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {isQuiz && past.length > 0 && (
        <Card padding="lg">
          <h3 className="mb-3 font-display font-semibold text-text-900">Keçirilmiş oyunlar</h3>
          <ul className="flex flex-col divide-y divide-border-soft">
            {past.map((p) => (
              <li key={p.sessionId} className="flex flex-wrap items-center gap-3 py-3 text-body-sm">
                <span className="font-semibold text-text-900">{p.examTitle}</span>
                <span className="text-text-500">
                  {formatDateTime(p.startedAt)} · {p.playerCount} oyunçu
                </span>
                <span className="ml-auto text-text-700">
                  {p.podium.map((r) => `${['🥇', '🥈', '🥉'][r.rank - 1] ?? r.rank} ${r.nickname} (${r.score})`).join('  ')}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {editing && (
        <ExamEditor
          kind={kind}
          exam={editing === 'new' ? null : editing}
          token={token}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {assigning && <AssignModal exam={assigning} role={role} token={token} onClose={() => setAssigning(null)} onChanged={load} />}
      {results && <ResultsModal exam={results} token={token} onClose={() => setResults(null)} />}
      <Modal open={!!releasing} onClose={() => setReleasing(null)} title="Nəticələri elan etmək?">
        <p className="text-body text-text-700">
          "{releasing?.title}" üzrə uşaqlar ballarını, düzgün cavabları və rəyləri görəcək, qazandıqları XP hesablarına yazılacaq.
          Hələ yoxlanılmamış açıq cavablar yoxlananda dərhal görünəcək. Bunu geri qaytarmaq olmur.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="outline" onClick={() => setReleasing(null)}>
            Ləğv et
          </Button>
          <Button
            onClick={() => {
              const r = releasing;
              setReleasing(null);
              if (r) run(`rel-${r.id}`, () => releaseResults(r.id, token), 'Nəticələr elan olundu.');
            }}
          >
            Elan et
          </Button>
        </div>
      </Modal>
      <Modal open={!!deleting} onClose={() => setDeleting(null)} title={`${isQuiz ? 'Viktorinanı' : 'İmtahanı'} silmək?`}>
        <p className="text-body text-text-700">
          "{deleting?.title}" siyahıdan və uşaqların ekranından yığışdırılacaq. Artıq verilmiş cavablar və nəticələr saxlanılır.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="outline" onClick={() => setDeleting(null)}>
            Ləğv et
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              const d = deleting;
              setDeleting(null);
              if (d) run(`del-${d.id}`, () => deleteExam(d.id, token), 'Silindi.');
            }}
          >
            Sil
          </Button>
        </div>
      </Modal>
    </div>
  );
}
