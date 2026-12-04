import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, Check, CheckCheck, Lock, MessageCirclePlus, Pencil, Search, SendHorizontal, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import Input from '../ui/Input';
import ConnectionBanner from '../ui/ConnectionBanner';
import { ChildAvatar, GroupAvatar, TeacherAvatar } from './ChatAvatars';
import { ConfirmModal, GroupModal, NewChatModal } from './ChatModals';
import {
  deleteGroup,
  deleteMessage,
  formatClock,
  formatDay,
  formatListTime,
  isSameDay,
  listMessages,
  markRead,
  MAX_MESSAGE_LENGTH,
  sendMessage,
  useChatInbox,
  type ChatMessage,
  type Conversation,
  type Viewer,
} from '../../lib/chatService';

type ModalState =
  | null
  | { type: 'new' }
  | { type: 'group'; group?: Conversation }
  | { type: 'deleteGroup'; group: Conversation }
  | { type: 'deleteMessage'; message: ChatMessage };

const norm = (s: string) => s.toLocaleLowerCase('az');

function isMine(m: ChatMessage, v: Viewer) {
  return m.senderType === v.kind && m.senderId === v.id;
}

function ConversationAvatar({ c, viewer, size = 'md' }: { c: Conversation; viewer: Viewer; size?: 'sm' | 'md' }) {
  if (c.kind === 'group') return <GroupAvatar size={size} />;
  if (viewer.kind === 'teacher') return <ChildAvatar emoji={c.members[0]?.avatarEmoji ?? ''} size={size} />;
  return <TeacherAvatar size={size} />;
}

function preview(c: Conversation, viewer: Viewer): string {
  const m = c.lastMessage;
  if (!m) return c.kind === 'group' ? `${c.members.length} şagird` : 'Hələ mesaj yoxdur';
  const text = m.deleted ? 'Mesaj silindi' : m.body.replace(/\s+/g, ' ');
  if (isMine(m, viewer)) return `Siz: ${text}`;
  if (c.kind === 'group') return `${m.senderName.split(' ')[0]}: ${text}`;
  return text;
}

/** WhatsApp-style messaging: the conversation list on the left, the open
 *  chat on the right (one at a time on phones). Used by the teacher panel,
 *  the child's /mesajlar, and read-only by the parent (`readOnly`: no
 *  composer, no moderation, and nothing gets marked as read). */
export default function ChatView({ viewer, readOnly = false, className = '' }: { viewer: Viewer; readOnly?: boolean; className?: string }) {
  const inbox = useChatInbox(viewer);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // a conversation just opened or created, until the live list includes it
  // (an empty direct chat isn't listed until its first message)
  const [opened, setOpened] = useState<Conversation | null>(null);
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<ModalState>(null);
  const isTeacher = viewer.kind === 'teacher';

  const list = useMemo(() => inbox.conversations ?? [], [inbox.conversations]);
  const selected = list.find((c) => c.id === selectedId) ?? (opened && opened.id === selectedId ? opened : null);
  const shown = list.filter((c) => norm(c.title).includes(norm(query.trim())));

  function open(c: Conversation) {
    setOpened(c);
    setSelectedId(c.id);
    setModal(null);
    inbox.refresh();
  }

  return (
    <div className={`flex min-h-[420px] overflow-hidden rounded-md border border-border bg-surface shadow-soft ${className}`}>
      <ConnectionBanner show={!inbox.connected} />

      {/* conversation list */}
      <aside className={`${selected ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r border-border md:w-80 lg:w-96`}>
        <div className="flex flex-col gap-3 border-b border-border p-4">
          {!readOnly && (
            <div className="flex gap-2">
              <button
                onClick={() => setModal({ type: 'new' })}
                className="flex h-10 flex-1 items-center justify-center gap-2 rounded-sm bg-primary px-3 text-body-sm font-semibold text-white hover:brightness-95"
              >
                <MessageCirclePlus size={16} /> Yeni söhbət
              </button>
              {isTeacher && (
                <button
                  onClick={() => setModal({ type: 'group' })}
                  className="flex h-10 flex-1 items-center justify-center gap-2 rounded-sm border border-border px-3 text-body-sm font-semibold text-text-700 hover:bg-surface-alt"
                >
                  <Users size={16} /> Yeni qrup
                </button>
              )}
            </div>
          )}
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-400" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Söhbət axtar" className="h-10 pl-9" />
          </div>
        </div>
        <div className="scrollbar-thin flex-1 overflow-y-auto">
          {inbox.error ? (
            <p className="p-6 text-center text-body-sm text-text-500">{inbox.error}</p>
          ) : inbox.conversations === null ? (
            <p className="p-6 text-center text-body-sm text-text-500">Yüklənir...</p>
          ) : list.length === 0 ? (
            <p className="p-6 text-center text-body-sm leading-relaxed text-text-500">
              {readOnly
                ? 'Uşağınızın hələ mesajı yoxdur.'
                : isTeacher
                  ? '“Yeni söhbət” ilə şagirdə yazın və ya “Yeni qrup” ilə sinif qrupu yaradın.'
                  : 'Hələ mesaj yoxdur. Müəlliminə yazmaq üçün “Yeni söhbət” düyməsinə bas.'}
            </p>
          ) : shown.length === 0 ? (
            <p className="p-6 text-center text-body-sm text-text-500">Heç nə tapılmadı.</p>
          ) : (
            shown.map((c) => (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className={`flex w-full items-center gap-3 border-b border-border/60 px-4 py-3 text-left transition-colors ${
                  c.id === selectedId ? 'bg-surface-alt' : 'hover:bg-surface-alt/60'
                }`}
              >
                <ConversationAvatar c={c} viewer={viewer} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-body font-semibold text-text-900">{c.title}</span>
                    {c.lastMessage && (
                      <span className={`shrink-0 text-caption ${c.unread ? 'font-semibold text-primary' : 'text-text-400'}`}>
                        {formatListTime(c.lastMessage.createdAt)}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className={`truncate text-body-sm ${c.lastMessage?.deleted ? 'italic text-text-400' : 'text-text-500'}`}>
                      {preview(c, viewer)}
                    </span>
                    {c.unread > 0 && !readOnly && (
                      <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-white">
                        {c.unread > 99 ? '99+' : c.unread}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </aside>

      {/* the open chat */}
      <section className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
        {selected ? (
          <Thread
            key={selected.id}
            viewer={viewer}
            conv={selected}
            version={inbox.version}
            readOnly={readOnly}
            onBack={() => setSelectedId(null)}
            onEdit={() => setModal({ type: 'group', group: selected })}
            onDelete={() => setModal({ type: 'deleteGroup', group: selected })}
            onDeleteMessage={(message) => setModal({ type: 'deleteMessage', message })}
            onSent={inbox.refresh}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-bg p-8 text-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-surface-alt text-primary">
              <MessageCirclePlus size={28} />
            </span>
            <p className="max-w-xs text-body-sm text-text-500">Mesajları görmək üçün soldan söhbət seçin.</p>
          </div>
        )}
      </section>

      {modal?.type === 'new' && <NewChatModal viewer={viewer} onClose={() => setModal(null)} onOpened={open} />}
      {modal?.type === 'group' && (
        <GroupModal viewer={viewer} group={modal.group} onClose={() => setModal(null)} onSaved={open} />
      )}
      {modal?.type === 'deleteGroup' && (
        <ConfirmModal
          title="Qrupu sil"
          text={`"${modal.group.title}" qrupu və bütün mesajları şagirdlər üçün də silinəcək.`}
          confirmLabel="Sil"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await deleteGroup(viewer, modal.group.id);
            toast.success('Qrup silindi.');
            setSelectedId(null);
            inbox.refresh();
          }}
        />
      )}
      {modal?.type === 'deleteMessage' && (
        <ConfirmModal
          title="Mesajı sil"
          text="Mesaj hamı üçün silinəcək; yerində “Mesaj silindi” görünəcək."
          confirmLabel="Sil"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await deleteMessage(viewer, modal.message.id);
            inbox.refresh();
          }}
        />
      )}
    </div>
  );
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

function Thread({
  viewer,
  conv,
  version,
  readOnly,
  onBack,
  onEdit,
  onDelete,
  onDeleteMessage,
  onSent,
}: {
  viewer: Viewer;
  conv: Conversation;
  version: number;
  readOnly: boolean;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDeleteMessage: (m: ChatMessage) => void;
  onSent: () => void;
}) {
  const isTeacher = viewer.kind === 'teacher';
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderLoaded = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // keep the view at the newest message
  const restore = useRef<{ height: number; top: number } | null>(null);
  const lastMarked = useRef(0);
  const visible = useDocumentVisible();

  // the newest page, again whenever something changed (merged with any
  // older pages already loaded)
  useEffect(() => {
    let cancelled = false;
    listMessages(viewer, conv.id)
      .then((page) => {
        if (cancelled) return;
        setMessages((prev) => {
          const first = page.messages[0]?.seq ?? Number.POSITIVE_INFINITY;
          return [...prev.filter((m) => m.seq < first), ...page.messages];
        });
        if (!olderLoaded.current) setHasMore(page.hasMore);
        setLoaded(true);
      })
      .catch((e) => !cancelled && toast.error(e.message));
    return () => {
      cancelled = true;
    };
  }, [viewer, conv.id, version]);

  async function loadOlder() {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await listMessages(viewer, conv.id, first.seq);
      const el = scrollRef.current;
      if (el) restore.current = { height: el.scrollHeight, top: el.scrollTop };
      olderLoaded.current = true;
      setHasMore(page.hasMore);
      setMessages((prev) => [...page.messages.filter((m) => !prev.some((p) => p.id === m.id)), ...prev]);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  }

  const lastId = messages.at(-1)?.id;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (restore.current) {
      el.scrollTop = el.scrollHeight - restore.current.height + restore.current.top;
      restore.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, lastId]);

  // mark as read while the chat is on screen (never in the parent's view)
  const myRead = isTeacher ? conv.teacherLastReadSeq : (conv.members.find((m) => m.childId === viewer.id)?.lastReadSeq ?? 0);
  const lastSeq = messages.at(-1)?.seq ?? 0;
  useEffect(() => {
    if (readOnly || !visible || lastSeq <= myRead || lastSeq <= lastMarked.current) return;
    lastMarked.current = lastSeq;
    markRead(viewer, conv.id, lastSeq).catch(() => {
      lastMarked.current = 0;
    });
  }, [readOnly, visible, lastSeq, myRead, viewer, conv.id]);

  // everyone else has read up to here (for the ✓✓ on your own messages)
  const othersRead = useMemo(() => {
    const seqs = isTeacher
      ? conv.members.map((m) => m.lastReadSeq)
      : [conv.teacherLastReadSeq, ...conv.members.filter((m) => m.childId !== viewer.id).map((m) => m.lastReadSeq)];
    return seqs.length ? Math.min(...seqs) : 0;
  }, [conv, viewer.id, isTeacher]);

  async function send(text: string) {
    const m = await sendMessage(viewer, conv.id, text);
    stick.current = true;
    setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev, m]));
    onSent();
  }

  const subtitle =
    conv.kind === 'group'
      ? conv.members.length > 0
        ? `${isTeacher ? '' : `${conv.teacherName}, `}${conv.members.map((m) => m.name.split(' ')[0]).join(', ')}`
        : 'Qrupda şagird yoxdur'
      : isTeacher
        ? 'Şagird'
        : 'Müəllim';

  return (
    <>
      <header className="flex items-center gap-3 border-b border-border px-3 py-3 sm:px-4">
        <button onClick={onBack} aria-label="Geri" className="flex size-9 items-center justify-center rounded-full text-text-700 hover:bg-surface-alt md:hidden">
          <ArrowLeft size={20} />
        </button>
        <ConversationAvatar c={conv} viewer={viewer} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 truncate text-body font-bold text-text-900">
            {conv.title}
            {conv.kind === 'group' && conv.teacherOnly && <Lock size={13} className="shrink-0 text-text-400" aria-label="Yalnız müəllim yazır" />}
          </p>
          <p className="truncate text-caption text-text-500">{subtitle}</p>
        </div>
        {isTeacher && !readOnly && conv.kind === 'group' && (
          <div className="flex gap-1">
            <button onClick={onEdit} aria-label="Qrupu redaktə et" title="Qrupu redaktə et" className="flex size-9 items-center justify-center rounded-full text-text-700 hover:bg-surface-alt">
              <Pencil size={17} />
            </button>
            <button onClick={onDelete} aria-label="Qrupu sil" title="Qrupu sil" className="flex size-9 items-center justify-center rounded-full text-error hover:bg-surface-alt">
              <Trash2 size={17} />
            </button>
          </div>
        )}
      </header>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="scrollbar-thin flex-1 overflow-y-auto bg-bg px-3 py-4 sm:px-6"
      >
        {hasMore && (
          <div className="mb-3 flex justify-center">
            <button onClick={loadOlder} disabled={loadingOlder} className="rounded-full border border-border bg-surface px-4 py-1.5 text-caption font-semibold text-text-700 hover:bg-surface-alt">
              {loadingOlder ? 'Yüklənir...' : 'Əvvəlki mesajlar'}
            </button>
          </div>
        )}
        {!loaded ? (
          <p className="pt-10 text-center text-body-sm text-text-500">Yüklənir...</p>
        ) : messages.length === 0 ? (
          <p className="pt-10 text-center text-body-sm text-text-500">
            {readOnly ? 'Bu söhbətdə hələ mesaj yoxdur.' : 'Hələ mesaj yoxdur. İlk mesajı siz yazın 👋'}
          </p>
        ) : (
          messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || !isSameDay(prev.createdAt, m.createdAt);
            const mine = isMine(m, viewer);
            const firstOfRun = newDay || !prev || prev.senderType !== m.senderType || prev.senderId !== m.senderId;
            const showSender = conv.kind === 'group' && !mine && firstOfRun;
            return (
              <Fragment key={m.id}>
                {newDay && (
                  <div className="my-3 flex justify-center">
                    <span className="rounded-full bg-surface px-3 py-1 text-caption font-semibold text-text-500 shadow-soft">{formatDay(m.createdAt)}</span>
                  </div>
                )}
                <div className={`group flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'} ${firstOfRun ? 'mt-3' : 'mt-1'}`}>
                  {conv.kind === 'group' && !mine && (
                    <span className="w-8 shrink-0">
                      {showSender && (m.senderType === 'teacher' ? <TeacherAvatar size="sm" /> : <ChildAvatar emoji={m.senderAvatar} size="sm" />)}
                    </span>
                  )}
                  {mine && isTeacher && !readOnly && !m.deleted && (
                    <DeleteButton onClick={() => onDeleteMessage(m)} />
                  )}
                  <div
                    className={`max-w-[80%] rounded-2xl px-3.5 py-2 shadow-soft sm:max-w-[65%] ${
                      mine ? 'rounded-br-md bg-primary text-white' : 'rounded-bl-md border border-border bg-surface text-text-900'
                    }`}
                  >
                    {showSender && (
                      <p className={`mb-0.5 text-caption font-bold ${m.senderType === 'teacher' ? 'text-primary' : 'text-success'}`}>
                        {m.senderName}
                        {m.senderType === 'teacher' && ' · Müəllim'}
                      </p>
                    )}
                    {m.deleted ? (
                      <p className={`text-body-sm italic ${mine ? 'text-white/75' : 'text-text-400'}`}>Mesaj silindi</p>
                    ) : (
                      <p className="text-body-sm break-words whitespace-pre-wrap">{m.body}</p>
                    )}
                    <p className={`mt-0.5 flex items-center justify-end gap-1 text-[11px] ${mine ? 'text-white/75' : 'text-text-400'}`}>
                      {formatClock(m.createdAt)}
                      {mine &&
                        !m.deleted &&
                        (m.seq <= othersRead ? (
                          <CheckCheck size={14} aria-label="Oxunub" className="text-[#a7f3d0]" />
                        ) : (
                          <Check size={14} aria-label="Göndərilib" />
                        ))}
                    </p>
                  </div>
                  {!mine && isTeacher && !readOnly && !m.deleted && <DeleteButton onClick={() => onDeleteMessage(m)} />}
                </div>
              </Fragment>
            );
          })
        )}
      </div>

      {readOnly ? (
        <p className="border-t border-border bg-surface-alt px-4 py-3 text-center text-body-sm text-text-500">
          Valideyn baxışı: mesajları yalnız oxuya bilərsiniz.
        </p>
      ) : !conv.canWrite ? (
        <p className="flex items-center justify-center gap-2 border-t border-border bg-surface-alt px-4 py-3 text-center text-body-sm text-text-500">
          <Lock size={14} />
          {isTeacher ? 'Şagird artıq siniflərinizdə deyil; köhnə mesajlar görünür.' : 'Bu qrupda yalnız müəllim yaza bilər.'}
        </p>
      ) : (
        <Composer onSend={send} />
      )}
    </>
  );
}

function DeleteButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-label="Mesajı sil"
      title="Mesajı sil"
      className="mb-1 flex size-7 shrink-0 items-center justify-center rounded-full text-text-400 opacity-60 hover:bg-surface hover:text-error focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
    >
      <Trash2 size={14} />
    </button>
  );
}

function Composer({ onSend }: { onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text]);

  async function submit() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await onSend(body);
      setText('');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
      ref.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  const left = MAX_MESSAGE_LENGTH - text.length;
  return (
    <div className="flex items-end gap-2 border-t border-border bg-surface p-3">
      <div className="relative flex-1">
        <textarea
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Mesaj yazın"
          aria-label="Mesaj"
          className="scrollbar-thin block w-full resize-none rounded-2xl border border-border bg-bg px-4 py-2.5 text-body-sm text-text-900 outline-none placeholder:text-text-400 focus:border-primary"
        />
        {left < 200 && <span className="absolute right-3 -top-5 text-[11px] text-text-400">{left}</span>}
      </div>
      <button
        onClick={submit}
        disabled={!text.trim() || sending}
        aria-label="Göndər"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-white transition hover:brightness-95 disabled:opacity-40"
      >
        <SendHorizontal size={19} />
      </button>
    </div>
  );
}
