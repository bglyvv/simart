import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Presentation, Radio } from 'lucide-react';
import { toast } from 'sonner';
import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import { LessonHistory } from '../components/lesson/LessonParts';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import { listClasses, type ClassSummary } from '../lib/examService';
import { listLessons, startLesson, type Lesson, type Viewer } from '../lib/lessonService';

/** /muellim/dersler — start a live lesson for a class; past lessons with
 *  their board pictures. */
export default function TeacherLessonsPage() {
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const teacher = useTeacherStore((s) => s.teacher);
  const viewer = useMemo<Viewer | null>(
    () => (teacher ? { kind: 'teacher', token: teacher.token, id: teacher.teacherId } : null),
    [teacher],
  );
  const [classes, setClasses] = useState<ClassSummary[] | null>(null);
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [classId, setClassId] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;
    Promise.all([listClasses(viewer.token), listLessons(viewer)])
      .then(([c, l]) => {
        if (cancelled) return;
        setClasses(c);
        setLessons(l);
      })
      .catch((e) => toast.error(e.message));
    return () => {
      cancelled = true;
    };
  }, [viewer]);

  const live = lessons?.find((l) => l.live);
  const chosen = classId || classes?.[0]?.id || '';

  async function start(e: FormEvent) {
    e.preventDefault();
    if (!viewer) return;
    setBusy(true);
    try {
      const l = await startLesson(viewer, chosen, title);
      navigate(`/muellim/ders/${l.id}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <TeacherShell>
      <Topbar title="Dərslər" subtitle="Canlı dərs: lövhə və səsli ünsiyyət" onMenuClick={openMenu} />
      <div className="flex flex-col gap-6 p-4 sm:p-8">
        {live ? (
          <Card padding="lg" className="flex flex-wrap items-center gap-4 border-2 border-error">
            <span className="flex items-center gap-1.5 rounded-full bg-error px-3 py-1 text-caption font-bold text-white">
              <Radio size={14} /> CANLI
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-body font-bold text-text-900">{live.title}</p>
              <p className="text-body-sm text-text-500">{live.className} · dərs davam edir</p>
            </div>
            <Button onClick={() => navigate(`/muellim/ders/${live.id}`)}>Dərsə qayıt</Button>
          </Card>
        ) : (
          <Card padding="lg">
            <form onSubmit={start} className="flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <span className="flex size-11 items-center justify-center rounded-sm bg-surface-alt text-primary">
                  <Presentation size={20} />
                </span>
                <div>
                  <p className="text-body font-bold text-text-900">Canlı dərs başlat</p>
                  <p className="text-body-sm text-text-500">Sinfin şagirdləri “Canlı dərs” bildirişi görəcək və bir kliklə qoşulacaq.</p>
                </div>
              </div>
              {classes && classes.length === 0 ? (
                <p className="rounded-sm bg-surface-alt p-4 text-body-sm text-text-700">
                  Əvvəlcə “Siniflər” bölməsində sinif yaradın və kodu valideynlərə göndərin.
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
                  <label className="flex flex-col gap-1.5">
                    <span className="text-body-sm font-semibold text-text-900">Sinif</span>
                    <select
                      value={chosen}
                      onChange={(e) => setClassId(e.target.value)}
                      className="h-12 rounded-sm border border-border bg-surface px-3 text-body text-text-900"
                    >
                      {(classes ?? []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.memberCount})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="text-body-sm font-semibold text-text-900">Mövzu</span>
                    <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Dərsin mövzusu" />
                  </label>
                  <Button type="submit" disabled={busy || !chosen || !title.trim()}>
                    {busy ? 'Başlayır...' : 'Dərsi başlat'}
                  </Button>
                </div>
              )}
            </form>
          </Card>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="text-h4 font-bold text-text-900">Keçirilmiş dərslər</h2>
          {viewer && lessons ? <LessonHistory viewer={viewer} lessons={lessons} /> : <p className="text-body-sm text-text-500">Yüklənir...</p>}
        </section>
      </div>
    </TeacherShell>
  );
}
