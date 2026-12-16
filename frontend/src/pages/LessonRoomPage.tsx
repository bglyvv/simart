import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Hand, LogOut, Mic, MicOff, Pencil, Presentation, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import Whiteboard from '../components/lesson/Whiteboard';
import { Elapsed, ParticipantList, RoomHeader } from '../components/lesson/LessonParts';
import ConnectionBanner from '../components/ui/ConnectionBanner';
import BetaBanner from '../components/BetaBanner';
import { useAppStore, useActiveChild } from '../store/useAppStore';
import {
  fetchBoardCopy,
  iceServers,
  raiseHand,
  sendSignal,
  useLessonState,
  type IceServer,
  type Signal,
  type Viewer,
} from '../lib/lessonService';
import { StudentLink } from '../lib/lessonRtc';
import { applyMessage, isValidOp, type BoardMessage, type BoardOp } from '../lib/whiteboard';
import LoadingState from '../components/ui/LoadingState';

const FALLBACK_ICE: IceServer[] = [{ urls: ['stun:stun.l.google.com:19302'] }];
const RETRY_MS = 15000;
const LIVE_STALE_MS = 3000;

type LinkStatus = 'idle' | 'connecting' | 'connected' | 'failed';

/** /ders/:lessonId — a student in a live lesson: the teacher's board and
 *  voice; speaking and drawing only while the teacher allows it. */
export default function LessonRoomPage() {
  const { lessonId } = useParams();
  const navigate = useNavigate();
  const token = useAppStore((s) => s.parent?.token);
  const child = useActiveChild();
  const childId = child?.childId;
  const viewer = useMemo<Viewer | null>(
    () => (token && childId ? { kind: 'child', token, id: childId } : null),
    [token, childId],
  );
  // joining is a click, so the browser lets the teacher's voice play
  const [joined, setJoined] = useState(false);
  const [ice, setIce] = useState<IceServer[] | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const linkRef = useRef<StudentLink | null>(null);
  const [link, setLink] = useState<LinkStatus>('idle');
  const [direct, setDirect] = useState(false); // the board channel is up
  const [ops, setOps] = useState<BoardOp[]>([]);
  const [live, setLive] = useState<Record<string, { op: BoardOp; at: number }>>({});
  const [selfMuted, setSelfMuted] = useState(false);
  const [micDenied, setMicDenied] = useState(false);
  const lastOffer = useRef(0);

  const onMessage = useCallback((msg: BoardMessage) => {
    if (msg.k === 'sync') {
      setDirect(true);
      setOps(msg.ops.filter(isValidOp));
      return;
    }
    if (msg.k === 'live') {
      if (isValidOp(msg.op)) setLive((prev) => ({ ...prev, [msg.op.id]: { op: msg.op, at: Date.now() } }));
      return;
    }
    if (msg.k === 'op' && !isValidOp(msg.op)) return;
    setOps((prev) => applyMessage(prev, msg));
    if (msg.k === 'op') {
      setLive((prev) => {
        if (!prev[msg.op.id]) return prev;
        const next = { ...prev };
        delete next[msg.op.id];
        return next;
      });
    }
    if (msg.k === 'clear') setLive({});
  }, []);

  const onSignals = useCallback((signals: Signal[]) => {
    for (const s of signals) {
      const l = linkRef.current;
      if (s.data.type === 'answer' && l && s.data.offerId === l.offerId) l.accept(s.data.sdp).catch(() => setLink('failed'));
    }
  }, []);

  const { state, connected, error } = useLessonState(joined ? viewer : null, lessonId, onSignals);
  const me = state?.me ?? null;

  useEffect(() => {
    if (!viewer) return;
    iceServers(viewer)
      .then(setIce)
      .catch(() => setIce(FALLBACK_ICE));
  }, [viewer]);

  // connect to the teacher (again when their page reloads or the link fails)
  const connect = useCallback(
    async (epoch: string) => {
      if (!viewer || !lessonId || !ice || !audioRef.current) return;
      linkRef.current?.close();
      setDirect(false);
      setLink('connecting');
      lastOffer.current = Date.now();
      const l = new StudentLink(ice, epoch, audioRef.current, {
        onMessage,
        onStatus: (s) => {
          if (linkRef.current !== l) return;
          setLink(s);
          if (s === 'failed') setDirect(false);
        },
      });
      linkRef.current = l;
      try {
        const sdp = await l.offer();
        await sendSignal(viewer, lessonId, 'teacher', { type: 'offer', sdp, offerId: l.offerId, epoch });
      } catch {
        if (linkRef.current === l) setLink('failed');
      }
    },
    [viewer, lessonId, ice, onMessage],
  );

  useEffect(() => {
    if (!joined || !state || state.ended || !state.teacherOnline || !state.teacherEpoch || !ice) return;
    const l = linkRef.current;
    const stale = l && l.status !== 'connected' && Date.now() - lastOffer.current > RETRY_MS;
    if (!l || l.epoch !== state.teacherEpoch || l.status === 'failed' || stale) void connect(state.teacherEpoch);
  }, [joined, state, ice, connect]);

  // retry a link stuck "connecting"
  useEffect(() => {
    if (link !== 'connecting' || !state?.teacherEpoch) return;
    const epoch = state.teacherEpoch;
    const t = setTimeout(() => {
      if (linkRef.current?.status !== 'connected') void connect(epoch);
    }, RETRY_MS);
    return () => clearTimeout(t);
  }, [link, state?.teacherEpoch, connect]);

  // without a direct link, follow the server's copy of the board
  useEffect(() => {
    if (!joined || direct || !viewer || !lessonId || !state || state.ended) return;
    let cancelled = false;
    fetchBoardCopy(viewer, lessonId)
      .then(({ board }) => {
        const copy = board as { ops?: unknown[] } | null;
        if (!cancelled && copy && Array.isArray(copy.ops)) setOps(copy.ops.filter(isValidOp));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [joined, direct, viewer, lessonId, state?.boardVersion, state?.ended, state]);

  // the mic follows the teacher's permission (and the student's own mute)
  const wantMic = !!me?.mic && !selfMuted && link === 'connected';
  useEffect(() => {
    const l = linkRef.current;
    if (!l) return;
    l.setMic(wantMic).then((ok) => setMicDenied(wantMic && !ok));
  }, [wantMic]);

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

  useEffect(() => () => linkRef.current?.close(), []);
  useEffect(() => {
    if (state?.ended) {
      linkRef.current?.close();
      linkRef.current = null;
    }
  }, [state?.ended]);

  function toggleHand() {
    if (!viewer || !lessonId || !me) return;
    raiseHand(viewer, lessonId, !me.hand).catch((e) => toast.error(e.message));
  }

  function commit(op: BoardOp) {
    setOps((prev) => [...prev, op]);
    linkRef.current?.send({ k: 'op', op });
  }

  if (!viewer) {
    return <p className="p-8 text-center text-body text-text-700">Dərslər qeydiyyatdan keçmiş uşaq profili üçündür.</p>;
  }

  if (!joined) {
    return (
      <div className="flex h-dvh flex-col bg-bg">
        <BetaBanner />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex max-w-sm flex-col items-center gap-4 rounded-md border border-border bg-surface p-8 text-center shadow-soft">
            <span className="flex size-16 items-center justify-center rounded-full bg-surface-alt text-primary">
              <Presentation size={30} />
            </span>
            <p className="text-h4 font-bold text-text-900">Canlı dərs</p>
            <p className="text-body-sm text-text-500">Müəllimin səsini eşitmək üçün qulaqlıq taxmaq tövsiyə olunur.</p>
            <button type="button" onClick={() => setJoined(true)} className="press h-12 w-full rounded-sm bg-primary font-semibold text-white hover:brightness-95">
              Dərsə qoşul
            </button>
            <Link to="/dersler" className="flex min-h-11 items-center px-3 text-body-sm font-semibold text-text-500 hover:text-text-900">
              Geri
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (error) return <p className="p-8 text-center text-body text-text-700">{error}</p>;
  if (!state) return <LoadingState label="Dərsə qoşulur…" className="p-8" />;

  if (state.ended) {
    return (
      <div className="flex h-dvh flex-col bg-bg">
        <BetaBanner />
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex max-w-sm flex-col items-center gap-4 rounded-md border border-border bg-surface p-8 text-center shadow-soft">
            <p className="text-h4 font-bold text-text-900">Dərs bitdi</p>
            <p className="text-body-sm text-text-500">Lövhənin şəklinə “Dərslər” bölməsindəki dərs tarixçəsindən baxa bilərsən.</p>
            <button type="button" onClick={() => navigate('/dersler')} className="press h-12 w-full rounded-sm bg-primary font-semibold text-white hover:brightness-95">
              Dərslərə qayıt
            </button>
          </div>
        </div>
      </div>
    );
  }

  const status = !state.teacherOnline
    ? 'Müəllim hələ qoşulmayıb...'
    : link === 'connected'
      ? null
      : link === 'failed'
        ? 'Birbaşa bağlantı qurulmadı: səs yoxdur, lövhə bir neçə saniyə gecikmə ilə yenilənir.'
        : 'Müəllimə qoşulur...';

  return (
    <div className="flex h-dvh flex-col bg-bg">
      <BetaBanner />
      <ConnectionBanner show={!connected} />
      <audio ref={audioRef} autoPlay className="hidden" />
      <RoomHeader title={state.lesson.title} subtitle={`${state.lesson.teacherName} · ${state.lesson.className}`}>
        <Elapsed since={state.lesson.startedAt} />
        <button
          type="button"
          onClick={toggleHand}
          aria-pressed={!!me?.hand}
          className={`press flex h-11 items-center gap-2 rounded-sm px-3 text-body-sm font-semibold ${
            me?.hand ? 'bg-[#d89e00] text-white' : 'border border-border bg-surface text-text-700 hover:bg-surface-alt'
          }`}
        >
          <Hand size={16} /> {me?.hand ? 'Əli endir' : 'Əl qaldır'}
        </button>
        {me?.mic && (
          <button
            type="button"
            aria-pressed={!selfMuted}
            onClick={() => setSelfMuted((m) => !m)}
            className={`press flex h-11 items-center gap-2 rounded-sm px-3 text-body-sm font-semibold ${
              selfMuted ? 'bg-surface-alt text-text-700' : 'bg-success text-white'
            }`}
          >
            {selfMuted ? <MicOff size={16} /> : <Mic size={16} />}
            {selfMuted ? 'Səssiz' : 'Danışırsan'}
          </button>
        )}
        <button
          type="button"
          onClick={() => navigate('/dersler')}
          className="press flex h-11 items-center gap-2 rounded-sm border border-border bg-surface px-3 text-body-sm font-semibold text-text-700 hover:bg-surface-alt"
        >
          <LogOut size={16} /> Çıx
        </button>
      </RoomHeader>

      {(status || micDenied || me?.pen) && (
        <div className="flex flex-col gap-1 px-3 pt-3">
          {status && (
            <p className="flex items-center gap-2 rounded-sm bg-surface-alt px-3 py-2 text-body-sm text-text-700">
              {link === 'failed' && <WifiOff size={15} className="shrink-0 text-error" />}
              {status}
            </p>
          )}
          {micDenied && (
            <p className="rounded-sm bg-[#fdecec] px-3 py-2 text-body-sm text-error">
              Mikrofona icazə verilmədi. Brauzerin ünvan sətrindən icazə ver.
            </p>
          )}
          {me?.pen && (
            <p className="flex items-center gap-2 rounded-sm bg-[#eef2ff] px-3 py-2 text-body-sm font-semibold text-primary">
              <Pencil size={15} /> Müəllim sənə lövhədə yazmağa icazə verdi.
            </p>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        <div className="min-h-[260px] flex-1">
          <Whiteboard
            ops={ops}
            live={Object.values(live).map((v) => v.op)}
            canDraw={!!me?.pen && direct}
            by={childId ?? ''}
            onLive={(op) => linkRef.current?.send({ k: 'live', op })}
            onCommit={commit}
          />
        </div>
        <aside className="scrollbar-thin w-full shrink-0 overflow-y-auto rounded-md border border-border bg-surface p-3 lg:w-64">
          <ParticipantList participants={state.participants} />
        </aside>
      </div>
    </div>
  );
}
