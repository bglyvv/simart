import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Radio } from 'lucide-react';
import AppShell, { useOpenMobileMenu } from '../components/AppShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import LoadingState from '../components/ui/LoadingState';
import ErrorState from '../components/ui/ErrorState';
import { isOffline } from '../lib/net';
import { LessonHistory } from '../components/lesson/LessonParts';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import { listLessons, type Lesson, type Viewer } from '../lib/lessonService';

/** /dersler — the child's live lessons (join) and past lessons with the
 *  saved board pictures. */
export default function LessonsPage() {
  const openMenu = useOpenMobileMenu();
  const navigate = useNavigate();
  const token = useAppStore((s) => s.parent?.token);
  const childId = useActiveChild()?.childId;
  const viewer = useMemo<Viewer | null>(
    () => (token && childId ? { kind: 'child', token, id: childId } : null),
    [token, childId],
  );
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;
    const load = () =>
      listLessons(viewer)
        .then((l) => {
          if (cancelled) return;
          setLessons(l);
          setError('');
        })
        .catch((e) => !cancelled && setError(isOffline(e) ? e.message : 'Dərslər yüklənmədi.'));
    load();
    const t = setInterval(load, 30000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [viewer]);

  const live = (lessons ?? []).filter((l) => l.live);

  return (
    <AppShell>
      <Topbar title="Dərslər" subtitle="Müəllimlərinin canlı dərsləri və lövhə şəkilləri" onMenuClick={openMenu} />
      <div className="flex flex-col gap-6 p-4 sm:p-8">
        {!viewer ? (
          <Card padding="lg" className="text-center text-body text-text-700">
            Dərslər qeydiyyatdan keçmiş uşaq profili üçündür. Valideyn hesabı ilə daxil olun.
          </Card>
        ) : error ? (
          <Card padding="lg"><ErrorState message={error} /></Card>
        ) : (
          <>
            {live.map((l) => (
              <Card key={l.id} padding="lg" className="flex flex-wrap items-center gap-4 border-2 border-error">
                <span className="flex items-center gap-1.5 rounded-full bg-error px-3 py-1 text-caption font-bold text-white">
                  <Radio size={14} /> CANLI
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-body font-bold text-text-900">{l.title}</p>
                  <p className="text-body-sm text-text-500">
                    {l.teacherName} · {l.className}
                  </p>
                </div>
                <Button type="button" onClick={() => navigate(`/ders/${l.id}`)}>Qoşul</Button>
              </Card>
            ))}
            {lessons && live.length === 0 && (
              <Card padding="lg" className="text-center text-body-sm text-text-500">
                İndi canlı dərs yoxdur. Müəllim dərsə başlayanda burada görünəcək.
              </Card>
            )}
            <section className="flex flex-col gap-3">
              <h2 className="text-h4 font-bold text-text-900">Keçirilmiş dərslər</h2>
              {lessons ? <LessonHistory viewer={viewer} lessons={lessons} /> : <LoadingState inline />}
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
