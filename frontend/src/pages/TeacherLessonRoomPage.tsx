import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Eraser, Mic, MicOff, PhoneOff, Trash2, Undo2, Volume2 } from 'lucide-react';
import { toast } from 'sonner';
import Whiteboard from '../components/lesson/Whiteboard';
import { Elapsed, ParticipantList, RoomHeader, type LinkState } from '../components/lesson/LessonParts';
import { ConfirmModal } from '../components/chat/ChatModals';
import ConnectionBanner from '../components/ui/ConnectionBanner';
import LoadingState from '../components/ui/LoadingState';
import BetaBanner from '../components/BetaBanner';
import { useTeacherStore } from '../store/useTeacherStore';
import {
  endLesson,
  iceServers,
  putBoardCopy,
  saveBoardImage,
  sendSignal,
  setPermissions,
  useLessonState,
  type IceServer,
  type LessonState,
  type Participant,
  type Signal,
  type Viewer,
} from '../lib/lessonService';
import { TeacherHub } from '../lib/lessonRtc';
import { boardPng, isValidOp, type BoardMessage, type BoardOp } from '../lib/whiteboard';

const FALLBACK_ICE: IceServer[] = [{ urls: ['stun:stun.l.google.com:19302'] }];
const LIVE_STALE_MS = 3000;

/** /muellim/ders/:lessonId — the teacher's live lesson: the board, the
 *  students (raised hands, mic and pen permissions) and the teacher's mic.
 *  This browser is the hub for every student's voice and board updates. */
export default function TeacherLessonRoomPage() {
  const { lessonId } = useParams();
  const navigate = useNavigate();
  const teacher = useTeacherStore((s) => s.teacher);
  const viewer = useMemo<Viewer | null>(
    () => (teacher ? { kind: 'teacher', token: teacher.token, id: teacher.teacherId } : null),
    [teacher],
  );
  const [epoch] = useState(() => Math.random().toString(36).slice(2));
  const [ice, setIce] = useState<IceServer[] | null>(null);
  const hubRef = useRef<TeacherHub | null>(null);
  const [ops, setOps] = useState<BoardOp[]>([]);
  const opsRef = useRef<BoardOp[]>([]);
  const [live, setLive] = useState<Record<string, { op: BoardOp; at: number }>>({});
  const [links, setLinks] = useState<Record<string, LinkState>>({});
  const [muted, setMuted] = useState(false);
  const [micOk, setMicOk] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [confirm, setConfirm] = useState<null | 'clear' | 'end'>(null);
  const stateRef = useRef<LessonState | null>(null);
  const pending = useRef<Signal[]>([]);

  useEffect(() => {
    opsRef.current = ops;
  }, [ops]);

  // a board operation, applied here and sent to every student but `from`
  const addOp = useCallback((op: BoardOp, from?: string) => {
    setOps((prev) => (prev.some((o) => o.id === op.id) ? prev : [...prev, op]));
    setLive((prev) => {
      if (!prev[op.id]) return prev;
      const next = { ...prev };
      delete next[op.id];
      return next;
    });
    hubRef.current?.broadcast({ k: 'op', op }, from);
  }, []);

  const answer = useCallback(
    (sig: Signal) => {
      const hub = hubRef.current;
      if (!hub || !viewer || !lessonId) {
        pending.current.push(sig);
        return;
      }
      if (sig.data.type !== 'offer') return;
      const { offerId } = sig.data;
      hub
        .answer(sig.from, sig.data.sdp)
        .then((sdp) => sendSignal(viewer, lessonId, sig.from, { type: 'answer', sdp, offerId }))
        .catch(() => setLinks((l) => ({ ...l, [sig.from]: 'failed' })));
    },
    [viewer, lessonId],
  );

  const onSignals = useCallback((signals: Signal[]) => signals.forEach(answer), [answer]);
  const { state, connected, error } = useLessonState(viewer, lessonId, onSignals, epoch);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // a student's board message: only from someone holding the pen
  const onStudentMessage = useCallback(
    (childId: string, msg: BoardMessage) => {
      const p = stateRef.current?.participants.find((x) => x.childId === childId);
      if (!p?.pen || (msg.k !== 'op' && msg.k !== 'live') || !isValidOp(msg.op)) return;
      const op = { ...msg.op, by: childId };
      if (msg.k === 'op') addOp(op, childId);
      else {
        setLive((prev) => ({ ...prev, [op.id]: { op, at: Date.now() } }));
        hubRef.current?.broadcast({ k: 'live', op }, childId);
      }
    },
    [addOp],
  );
  const onStudentMessageRef = useRef(onStudentMessage);
  useEffect(() => {
    onStudentMessageRef.current = onStudentMessage;
  }, [onStudentMessage]);

  useEffect(() => {
    if (!viewer) return;
    iceServers(viewer)
      .then(setIce)
      .catch(() => setIce(FALLBACK_ICE));
  }, [viewer]);

  // the hub: created once the ICE servers are known
  useEffect(() => {
    if (!ice) return;
    const hub = new TeacherHub(ice, {
      onChannelOpen: (id) => hub.sendTo(id, { k: 'sync', ops: opsRef.current }),
      onMessage: (id, msg) => onStudentMessageRef.current(id, msg),
      onStatus: (id, status) => setLinks((l) => ({ ...l, [id]: status })),
    });
    hubRef.current = hub;
    hub.startMic().then((ok) => {
      setMicOk(ok);
      setAudioBlocked(hub.audioSuspended);
      if (!ok) toast.error(hub.micError);
    });
    const waiting = pending.current;
    pending.current = [];
    waiting.forEach(answer);
    return () => {
      hub.close();
      if (hubRef.current === hub) hubRef.current = null;
    };
  }, [ice, answer]);

  // students who left: drop their connection
  useEffect(() => {
    const hub = hubRef.current;
    if (!hub || !state) return;
    for (const p of state.participants) if (!p.present && hub.has(p.childId)) hub.remove(p.childId);
  }, [state]);

  // the server's copy of the board (for students without a direct link)
  useEffect(() => {
    if (!viewer || !lessonId) return;
    const t = setTimeout(() => putBoardCopy(viewer, lessonId, { ops }).catch(() => {}), 2000);
    return () => clearTimeout(t);
  }, [ops, viewer, lessonId]);

  // in-progress strokes whose author went quiet
  useEffect(() => {
    const t = setInterval(() => {
      setLive((prev) => {
        const now = Date.now();
        const keep = Object.entries(prev).filter(([, v]) => now - v.at < LIVE_STALE_MS);
        return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep);
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (state?.ended) {
      toast.info('Dərs bitdi.');
      navigate('/muellim/dersler');
    }
  }, [state?.ended, navigate]);

  async function snapshot(): Promise<boolean> {
    if (!viewer || !lessonId || opsRef.current.length === 0) return true;
    try {
      await saveBoardImage(viewer, lessonId, await boardPng(opsRef.current));
      return true;
    } catch (e) {
      toast.error(`Lövhə şəkli saxlanılmadı: ${(e as Error).message}`);
      return false;
    }
  }

  async function clearBoard() {
    if (!(await snapshot())) return;
    setOps([]);
    setLive({});
    hubRef.current?.broadcast({ k: 'clear' });
    toast.success('Lövhənin şəkli saxlanıldı və lövhə təmizləndi.');
  }

  async function finish() {
    if (!viewer || !lessonId) return;
    await snapshot();
    await endLesson(viewer, lessonId);
    hubRef.current?.close();
    hubRef.current = null;
    toast.success('Dərs bitdi. Lövhə şəkli dərs tarixçəsində saxlanıldı.');
    navigate('/muellim/dersler');
  }

  function undo() {
    const last = [...opsRef.current].reverse().find((o) => o.by === 'teacher') ?? opsRef.current.at(-1);
    if (!last) return;
    setOps((prev) => prev.filter((o) => o.id !== last.id));
    hubRef.current?.broadcast({ k: 'undo', id: last.id });
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    hubRef.current?.setMuted(next);
  }

  function change(p: Participant, mic: boolean, pen: boolean) {
    if (!viewer || !lessonId) return;
    setPermissions(viewer, lessonId, p.childId, mic, pen).catch((e) => toast.error(e.message));
  }

  if (error) {
    return <p className="p-8 text-center text-body text-text-700">{error}</p>;
  }
  if (!state) {
    return <LoadingState label="Dərs yüklənir…" className="min-h-dvh" />;
  }

  const liveOps = Object.values(live).map((v) => v.op);
  const hands = state.participants.filter((p) => p.present && p.hand).length;

  return (
    <div className="flex h-dvh flex-col bg-bg">
      <BetaBanner />
      <ConnectionBanner show={!connected} />
      <RoomHeader title={state.lesson.title} subtitle={`${state.lesson.className} · müəllim`}>
        <Elapsed since={state.lesson.startedAt} />
        {audioBlocked && (
          <button
            type="button"
            onClick={() => hubRef.current?.resumeAudio().then(() => setAudioBlocked(false))}
            className="press flex h-11 items-center gap-2 rounded-sm bg-[#a86f00] px-3 text-body-sm font-semibold text-white"
          >
            <Volume2 size={16} aria-hidden /> Səsi aktiv et
          </button>
        )}
        <button
          type="button"
          onClick={toggleMute}
          disabled={!micOk}
          aria-pressed={micOk ? !muted : undefined}
          className={`press flex h-11 items-center gap-2 rounded-sm px-3 text-body-sm font-semibold transition-colors ${
            muted || !micOk ? 'bg-surface-alt text-text-700' : 'bg-success text-white'
          } disabled:opacity-60`}
        >
          {muted || !micOk ? <MicOff size={16} aria-hidden /> : <Mic size={16} aria-hidden />}
          {!micOk ? 'Mikrofon yoxdur' : muted ? 'Səssiz' : 'Mikrofon açıq'}
        </button>
        <button
          type="button"
          onClick={() => setConfirm('end')}
          className="press flex h-11 items-center gap-2 rounded-sm bg-error px-3 text-body-sm font-semibold text-white"
        >
          <PhoneOff size={16} aria-hidden /> Dərsi bitir
        </button>
      </RoomHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        <div className="min-h-[300px] flex-1">
          <Whiteboard
            ops={ops}
            live={liveOps}
            canDraw
            by="teacher"
            onLive={(op) => hubRef.current?.broadcast({ k: 'live', op })}
            onCommit={(op) => addOp(op)}
            extraTools={
              <>
                <button
                  type="button"
                  onClick={undo}
                  title="Geri al"
                  aria-label="Geri al"
                  className="press flex size-9 items-center justify-center rounded-sm text-text-700 transition-colors hover:bg-surface-alt"
                >
                  <Undo2 size={17} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirm('clear')}
                  title="Lövhəni təmizlə"
                  aria-label="Lövhəni təmizlə"
                  className="press flex size-9 items-center justify-center rounded-sm text-error transition-colors hover:bg-error-tint"
                >
                  <Trash2 size={17} aria-hidden />
                </button>
              </>
            }
          />
        </div>
        <aside className="scrollbar-thin w-full shrink-0 overflow-y-auto rounded-md border border-border bg-surface p-3 lg:w-72">
          {hands > 0 && (
            <p className="mb-3 rounded-sm bg-[#fff7e6] px-3 py-2 text-body-sm font-semibold text-[#8a6100]">
              ✋ {hands} şagird əl qaldırıb
            </p>
          )}
          <ParticipantList participants={state.participants} links={links} onChange={change} />
          <p className="mt-4 flex items-start gap-2 rounded-sm bg-surface-alt p-3 text-caption text-text-500">
            <Eraser size={14} aria-hidden className="mt-0.5 shrink-0" />
            Lövhə təmizlənəndə və dərs bitəndə lövhənin şəkli avtomatik saxlanılır.
          </p>
        </aside>
      </div>

      {confirm === 'clear' && (
        <ConfirmModal
          title="Lövhəni təmizlə"
          text="Lövhənin indiki şəkli dərs tarixçəsində saxlanılacaq, sonra lövhə hamı üçün təmizlənəcək."
          confirmLabel="Təmizlə"
          onClose={() => setConfirm(null)}
          onConfirm={clearBoard}
        />
      )}
      {confirm === 'end' && (
        <ConfirmModal
          title="Dərsi bitir"
          text="Lövhənin şəkli saxlanılacaq və dərs bütün şagirdlər üçün bitəcək."
          confirmLabel="Dərsi bitir"
          onClose={() => setConfirm(null)}
          onConfirm={finish}
        />
      )}
    </div>
  );
}
