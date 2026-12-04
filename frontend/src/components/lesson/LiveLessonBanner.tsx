import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Radio } from 'lucide-react';
import { useAppStore, useActiveChild } from '../../store/useAppStore';
import { listLessons, type Lesson, type Viewer } from '../../lib/lessonService';

/** A strip at the top of the child's pages while one of their teachers is
 *  teaching live (checked every 30 s). Hidden for a parent session. */
export default function LiveLessonBanner() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const token = useAppStore((s) => s.parent?.token);
  const childId = useActiveChild()?.childId;
  const viewer = useMemo<Viewer | null>(
    () => (!authedAsParent && token && childId ? { kind: 'child', token, id: childId } : null),
    [authedAsParent, token, childId],
  );
  const [live, setLive] = useState<Lesson | null>(null);

  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;
    const check = () =>
      listLessons(viewer)
        .then((l) => !cancelled && setLive(l.find((x) => x.live) ?? null))
        .catch(() => {});
    check();
    const t = setInterval(check, 30000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [viewer]);

  if (!viewer || !live || pathname === '/dersler') return null;
  return (
    <button
      onClick={() => navigate(`/ders/${live.id}`)}
      className="flex w-full items-center justify-center gap-2 bg-error px-4 py-2.5 text-body-sm font-semibold text-white hover:brightness-95"
    >
      <Radio size={16} className="animate-pulse" />
      Canlı dərs: {live.title} ({live.teacherName}) — qoşulmaq üçün toxun
    </button>
  );
}
