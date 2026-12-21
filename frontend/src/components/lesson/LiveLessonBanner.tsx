import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { Radio } from 'lucide-react';
import { useAppStore, useActiveChild, useFamilySession } from '../../store/useAppStore';
import { listLessons, type Lesson, type Viewer } from '../../lib/lessonService';
import { DUR, EASE_OUT } from '../ui/motion';

/** A fixed strip on the child's pages while one of their teachers is
 *  teaching live (checked every 30 s). Hidden for a parent session. */
export default function LiveLessonBanner() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const authedAsParent = useAppStore((s) => s.authedAsParent);
  const token = useFamilySession()?.token;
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

  const show = !!viewer && !!live && pathname !== '/dersler';

  // While the pill is up, tell AppShell how much room to leave at the bottom
  // of the page (--live-banner-space on phones, -md from md up), so the last
  // row of content can be scrolled clear of it.
  const pillRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const root = document.documentElement.style;
    const clear = () => {
      root.removeProperty('--live-banner-space');
      root.removeProperty('--live-banner-space-md');
    };
    const el = pillRef.current;
    if (!show || !el) {
      clear();
      return;
    }
    const update = () => {
      const h = el.offsetHeight;
      root.setProperty('--live-banner-space', `${h + 12}px`);
      root.setProperty('--live-banner-space-md', `${h + 36}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      clear();
    };
  }, [show, live?.id]);

  // A fixed strip, so a lesson starting never pushes the page down under the
  // child's finger: above the bottom nav on phones (clear of the theme
  // button), bottom-centre of the content column from md up.
  return (
    <div className="pointer-events-none fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-3 right-20 z-30 flex justify-center md:bottom-6 md:left-[calc(var(--sidebar-w)+1.5rem)] md:right-24">
      <AnimatePresence>
        {show && live && (
          <motion.button
            key={live.id}
            type="button"
            onClick={() => navigate(`/ders/${live.id}`)}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, transition: { duration: DUR.pop, ease: EASE_OUT } }}
            exit={{ opacity: 0, y: 8, transition: { duration: DUR.exit, ease: EASE_OUT } }}
            ref={pillRef}
            className="press focus-ring pointer-events-auto flex min-h-11 max-w-full items-center gap-2.5 rounded-2xl bg-error px-4 py-2 text-left text-white shadow-float hover:brightness-95"
          >
            <Radio size={18} aria-hidden className="shrink-0 animate-pulse motion-reduce:animate-none" />
            {/* Only the title and the teacher's name shorten; the call to
                action always stays readable. */}
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-body-sm font-semibold">Canlı dərs: {live.title}</span>
              <span className="flex min-w-0 text-caption text-white/90">
                <span className="truncate">{live.teacherName}</span>
                <span className="shrink-0 whitespace-nowrap">&nbsp;· qoşulmaq üçün toxun</span>
              </span>
            </span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
