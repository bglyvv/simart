import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Download, Hand, ImageIcon, Mic, MicOff, Pencil, Radio, X } from 'lucide-react';
import { toast } from 'sonner';
import { ChildAvatar } from '../chat/ChatAvatars';
import EmptyState from '../ui/EmptyState';
import { trapTab, useEscapeToClose, useFocusOnOpen, useScrollLock } from '../ui/useOverlay';
import { formatDateTime } from '../../lib/examService';
import { boardImageUrl, formatDuration, type Lesson, type Participant, type Viewer } from '../../lib/lessonService';

/** The live room's top bar. */
export function RoomHeader({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-3">
      <span className="flex items-center gap-1.5 rounded-full bg-error px-2.5 py-1 text-caption font-bold text-white">
        <Radio size={13} aria-hidden /> CANLI
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body font-bold text-text-900">{title}</p>
        <p className="truncate text-caption text-text-500">{subtitle}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}

/** "12 dəq" since the start, updating every 30 s. */
export function Elapsed({ since }: { since: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
  return <span className="text-caption font-semibold text-text-500 tabular-nums">{formatDuration(since)}</span>;
}

export type LinkState = 'connecting' | 'connected' | 'failed';

/** Who's in the lesson. With `onChange` (the teacher) each student gets mic
 *  and pen switches; raised hands come first. */
export function ParticipantList({
  participants,
  links,
  onChange,
}: {
  participants: Participant[];
  links?: Record<string, LinkState>;
  onChange?: (p: Participant, mic: boolean, pen: boolean) => void;
}) {
  const present = participants.filter((p) => p.present).sort((a, b) => Number(b.hand) - Number(a.hand));
  const away = participants.filter((p) => !p.present);
  return (
    <div className="flex flex-col gap-1">
      <p className="px-1 pb-1 text-caption font-bold tracking-wide text-text-500">DƏRSDƏ ({present.length})</p>
      {present.length === 0 && <p className="px-1 text-body-sm text-text-500">Hələ heç kim qoşulmayıb.</p>}
      {present.map((p) => {
        const link = links?.[p.childId];
        return (
          <div key={p.childId} className={`flex items-center gap-2 rounded-sm px-2 py-1.5 ${p.hand ? 'bg-[#fff7e6]' : ''}`}>
            <ChildAvatar emoji={p.avatarEmoji} name={p.name} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1 truncate text-body-sm font-semibold text-text-900">
                {p.name}
                {p.hand && <Hand size={14} className="shrink-0 text-[#d89e00]" aria-label="Əl qaldırıb" />}
              </p>
              {links && (
                <p className={`text-caption ${link === 'connected' ? 'text-success' : link === 'failed' ? 'text-error' : 'text-text-500'}`}>
                  {link === 'connected' ? 'Səs qoşulub' : link === 'failed' ? 'Səs qoşulmadı' : 'Qoşulur…'}
                </p>
              )}
            </div>
            {onChange ? (
              <>
                <button
                  type="button"
                  onClick={() => onChange(p, !p.mic, p.pen)}
                  title={p.mic ? 'Mikrofonu bağla' : 'Danışmağa icazə ver'}
                  aria-label={p.mic ? 'Mikrofonu bağla' : 'Danışmağa icazə ver'}
                  aria-pressed={p.mic}
                  className={`press flex size-9 shrink-0 items-center justify-center rounded-full transition-colors ${p.mic ? 'bg-success text-white' : 'text-text-500 hover:bg-surface-alt hover:text-text-900'}`}
                >
                  {p.mic ? <Mic size={15} aria-hidden /> : <MicOff size={15} aria-hidden />}
                </button>
                <button
                  type="button"
                  onClick={() => onChange(p, p.mic, !p.pen)}
                  title={p.pen ? 'Qələmi geri al' : 'Lövhədə yazmağa icazə ver'}
                  aria-label={p.pen ? 'Qələmi geri al' : 'Lövhədə yazmağa icazə ver'}
                  aria-pressed={p.pen}
                  className={`press flex size-9 shrink-0 items-center justify-center rounded-full transition-colors ${p.pen ? 'bg-primary text-white' : 'text-text-500 hover:bg-surface-alt hover:text-text-900'}`}
                >
                  <Pencil size={14} aria-hidden />
                </button>
              </>
            ) : (
              <span className="flex gap-1 text-text-500">
                {p.mic && <Mic size={14} className="text-success" aria-label="Danışa bilər" />}
                {p.pen && <Pencil size={13} className="text-primary" aria-label="Lövhədə yaza bilər" />}
              </span>
            )}
          </div>
        );
      })}
      {away.length > 0 && (
        <>
          <p className="mt-3 px-1 pb-1 text-caption font-bold tracking-wide text-text-500">AYRILIB ({away.length})</p>
          {away.map((p) => (
            <div key={p.childId} className="flex items-center gap-2 px-2 py-1 opacity-50">
              <ChildAvatar emoji={p.avatarEmoji} name={p.name} size="sm" />
              <p className="truncate text-body-sm text-text-700">{p.name}</p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Past lessons with their saved board pictures (loaded on expand). */
export function LessonHistory({ viewer, lessons }: { viewer: Viewer; lessons: Lesson[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const past = lessons.filter((l) => !l.live);
  if (past.length === 0) {
    return (
      <div className="rounded-md border border-border bg-surface">
        <EmptyState compact icon={<ImageIcon size={20} />} title="Hələ keçirilmiş dərs yoxdur." />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {past.map((l) => (
        <div key={l.id} className="rounded-md border border-border bg-surface">
          <button
            type="button"
            onClick={() => setOpen(open === l.id ? null : l.id)}
            aria-expanded={open === l.id}
            className="flex w-full items-center gap-3 rounded-md p-4 text-left transition-colors hover:bg-surface-alt/50"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-sm bg-surface-alt text-primary">
              <ImageIcon size={18} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-semibold text-text-900">{l.title}</span>
              <span className="block truncate text-caption text-text-500">
                {l.className} · {l.teacherName} · {formatDateTime(l.startedAt)} · {formatDuration(l.startedAt, l.endedAt)}
              </span>
            </span>
            <span className="shrink-0 text-caption font-semibold text-text-500">{l.boards.length} lövhə</span>
            <ChevronDown size={18} aria-hidden className={`shrink-0 text-text-500 transition-transform duration-200 ease-out ${open === l.id ? 'rotate-180' : ''}`} />
          </button>
          {open === l.id && <BoardGallery viewer={viewer} lesson={l} />}
        </div>
      ))}
    </div>
  );
}

function BoardGallery({ viewer, lesson }: { viewer: Viewer; lesson: Lesson }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const made: string[] = [];
    Promise.all(
      lesson.boards.map((b) =>
        boardImageUrl(viewer, lesson.id, b.id)
          .then((u) => {
            made.push(u);
            if (!cancelled) setUrls((prev) => ({ ...prev, [b.id]: u }));
          })
          .catch(() => {}),
      ),
    ).catch(() => toast.error('Lövhə şəkilləri yüklənmədi.'));
    return () => {
      cancelled = true;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [viewer, lesson]);

  if (lesson.boards.length === 0) {
    return <p className="border-t border-border p-4 text-body-sm text-text-500">Bu dərsdən lövhə şəkli saxlanılmayıb.</p>;
  }
  const fileName = (pos: number) => `${lesson.title.replace(/[^\p{L}\p{N}]+/gu, '-')}-lovhe-${pos}.png`;
  return (
    <div className="grid gap-3 border-t border-border p-4 sm:grid-cols-2 lg:grid-cols-3">
      {lesson.boards.map((b) => (
        <figure key={b.id} className="overflow-hidden rounded-sm border border-border bg-white">
          {urls[b.id] ? (
            <button type="button" onClick={() => setZoom(urls[b.id])} className="block w-full" aria-label={`Lövhə ${b.position} — böyüt`}>
              <img src={urls[b.id]} alt={`Lövhə ${b.position}`} className="aspect-video w-full object-contain" />
            </button>
          ) : (
            <div className="flex aspect-video items-center justify-center bg-border-soft text-caption text-text-500 motion-safe:animate-pulse" aria-busy="true">
              Yüklənir…
            </div>
          )}
          <figcaption className="flex items-center justify-between border-t border-border px-3 py-2 text-caption text-text-500">
            Lövhə {b.position}
            {urls[b.id] && (
              <a href={urls[b.id]} download={fileName(b.position)} className="flex items-center gap-1 font-semibold text-primary">
                <Download size={13} aria-hidden /> Yüklə
              </a>
            )}
          </figcaption>
        </figure>
      ))}
      {zoom && <BoardZoom src={zoom} onClose={() => setZoom(null)} />}
    </div>
  );
}

/** A board picture full screen: Escape or a tap anywhere closes it, focus
 *  goes to the close button and back to the thumbnail afterwards. */
function BoardZoom({ src, onClose }: { src: string; onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEscapeToClose(true, onClose);
  useScrollLock(true);
  useFocusOnOpen(true, panelRef, (el) => el.querySelector<HTMLElement>('button'));
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="Lövhə şəkli"
      tabIndex={-1}
      onKeyDown={trapTab}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 outline-none"
      onClick={onClose}
    >
      <button
        type="button"
        className="press absolute top-4 right-4 flex size-11 items-center justify-center rounded-full bg-white/90 text-text-900"
        aria-label="Bağla"
      >
        <X size={20} aria-hidden />
      </button>
      <img src={src} alt="Lövhə" className="max-h-full max-w-full rounded bg-white" />
    </div>
  );
}
