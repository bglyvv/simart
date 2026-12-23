import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUp, CloudAlert, Inbox, Loader2, MailOpen, Mail, Menu, Paperclip, RefreshCw, Reply, Search, SearchX, Star, X } from 'lucide-react';
import Button from '../components/ui/Button';
import EmptyState from '../components/ui/EmptyState';
import ErrorState from '../components/ui/ErrorState';
import Input from '../components/ui/Input';
import Skeleton from '../components/ui/Skeleton';
import copy from '../data/mail.json';
import { formatAzTime } from '../lib/date';
import type { FolderSlug, MailSummary } from '../lib/mailService';
import IconButton from './IconButton';
import { focusRow } from './focusRow';
import { displayName, fill, longDate, shortDate } from './format';
import {
  changeFlags,
  clearArrived,
  loadList,
  loadMore,
  selectAll,
  setSearch,
  setUnreadOnly,
  showFolder,
  sync,
  toggleSelected,
  useMailbox,
} from './mailboxStore';
import { ACTION_ICONS, FOLDER_ACTIONS, type ActionKey } from './messageActions';

const text = copy.list;
const SEARCH_DELAY_MS = 350;
/** Scrolled less than this, the first row is still in view. */
const AT_TOP_PX = 30;

export default function MessageList({
  folder,
  openUid,
  busyUid,
  onOpenMenu,
  onOpen,
  onAction,
  onShowInbox,
}: {
  folder: FolderSlug;
  openUid: number | null;
  /** The draft being fetched for the editor. */
  busyUid: number | null;
  onOpenMenu: () => void;
  onOpen: (message: MailSummary) => void;
  onAction: (action: ActionKey, uids: number[]) => void;
  onShowInbox: () => void;
}) {
  const { status, error, messages, total, query, nextBefore, loadingMore, moreFailed, selected, refreshing, syncError, lastSync, unreadOnly, uidValidity, arrived } =
    useMailbox();
  const listRef = useRef<HTMLUListElement>(null);
  const [focusUid, setFocusUid] = useState<number | null>(null);

  // ---- Rows that arrive above don't push what is being read ----
  // Done here because Safari has no scroll anchoring of its own.
  const scrollRef = useRef<HTMLDivElement>(null);
  const inView = useRef<{ uid: number; top: number }[]>([]);
  const [atTop, setAtTop] = useState(true);
  const noteScroll = useCallback(() => {
    const box = scrollRef.current;
    if (!box) return;
    // On phones the list is hidden while a message is open.
    setAtTop(box.clientHeight > 0 && box.scrollTop < AT_TOP_PX);
    if (!box.clientHeight) return;
    const end = box.scrollTop + box.clientHeight;
    inView.current = [...box.querySelectorAll<HTMLElement>('li[data-uid]')]
      .filter((row) => row.offsetTop + row.offsetHeight > box.scrollTop && row.offsetTop < end)
      .map((row) => ({ uid: Number(row.dataset.uid), top: row.offsetTop }));
  }, []);
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (box && box.clientHeight > 0 && box.scrollTop > 0) {
      for (const { uid, top } of inView.current) {
        const row = box.querySelector<HTMLElement>(`li[data-uid="${uid}"]`);
        if (!row) continue;
        if (row.offsetTop !== top) box.scrollTop += row.offsetTop - top;
        break;
      }
    }
    noteScroll();
  }, [messages, openUid, noteScroll]);

  // ---- New letters that aren't in view get a button that goes to them ----
  const inInbox = folder === 'inbox' && !query;
  const arrivedInView = inInbox && atTop && status === 'ready';
  useEffect(() => {
    if (arrivedInView && arrived.length) clearArrived();
  }, [arrivedInView, arrived]);
  const [searchReset, setSearchReset] = useState(0);

  function showArrived() {
    clearArrived();
    if (folder !== 'inbox') onShowInbox();
    else if (query) {
      setSearchReset((n) => n + 1);
      showFolder('inbox');
    } else {
      scrollRef.current?.scrollTo({ top: 0 });
      if (messages[0]) focusRow(listRef.current, messages[0].uid);
    }
  }

  // One row at a time is in the Tab order; the arrow keys move between rows.
  const has = (uid: number | null) => uid !== null && messages.some((m) => m.uid === uid);
  const tabUid = has(focusUid) ? focusUid : has(openUid) ? openUid : (messages[0]?.uid ?? null);

  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    const row = (e.target as HTMLElement).closest<HTMLElement>('li[data-uid]');
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    const at = messages.findIndex((m) => m.uid === Number(row.dataset.uid));
    const focusAt = (index: number) => {
      const next = messages[Math.max(0, Math.min(messages.length - 1, index))];
      if (next) focusRow(listRef.current, next.uid);
    };
    if (e.key === 'ArrowDown') focusAt(at + 1);
    else if (e.key === 'ArrowUp') focusAt(at - 1);
    else if (e.key === 'Home') focusAt(0);
    else if (e.key === 'End') focusAt(messages.length - 1);
    else if (e.key === 'Delete') {
      const uid = messages[at]?.uid;
      if (uid === undefined) return;
      const action = FOLDER_ACTIONS[folder].includes('trash') ? 'trash' : 'delete';
      if (action === 'trash') focusAt(at + 1 < messages.length ? at + 1 : at - 1);
      onAction(action, [uid]);
    } else return;
    e.preventDefault();
  }

  const uids = [...selected];
  const chosen = messages.filter((m) => selected.has(m.uid));
  const markSeen = chosen.some((m) => !m.seen);
  const canFilter = folder !== 'sent' && folder !== 'drafts';

  return (
    <>
      <header className="flex flex-col gap-2 border-b border-border px-3 pt-2 pb-1">
        <div className="flex items-center gap-1">
          <IconButton label={copy.nav.menu} onClick={onOpenMenu} className="-ml-1 md:hidden">
            <Menu size={20} aria-hidden />
          </IconButton>
          <h1 className="min-w-0 flex-1 truncate pl-1 font-display text-h4 font-semibold text-text-900">{copy.folders[folder]}</h1>
          <IconButton
            label={lastSync ? `${text.refresh}. ${fill(text.refreshed, { time: formatAzTime(lastSync) })}` : text.refresh}
            onClick={() => void sync({ manual: true })}
            disabled={refreshing}
            aria-busy={refreshing || undefined}
          >
            <RefreshCw size={17} aria-hidden className={refreshing ? 'animate-spin motion-reduce:animate-none' : ''} />
          </IconButton>
        </div>
        <SearchBox key={`${folder}${searchReset}`} />

        <div className="-mx-3 flex h-11 items-center pr-1">
          <label className="flex h-full w-11 shrink-0 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              aria-label={selected.size ? text.clearSelection : text.selectAll}
              disabled={!messages.length}
              checked={messages.length > 0 && selected.size === messages.length}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && selected.size < messages.length;
              }}
              onChange={() => selectAll(selected.size === 0)}
              className="size-4 cursor-pointer accent-primary"
            />
          </label>
          {selected.size > 0 ? (
            <>
              <span role="status" className="min-w-0 flex-1 truncate text-body-sm font-medium text-text-900 tabular-nums">
                {fill(text.selected, { n: selected.size })}
              </span>
              {canFilter && (
                <IconButton
                  label={markSeen ? copy.actions.markRead : copy.actions.markUnread}
                  onClick={() => {
                    void changeFlags(folder, uidValidity, uids, { seen: markSeen });
                    selectAll(false);
                  }}
                >
                  {markSeen ? <MailOpen size={18} aria-hidden /> : <Mail size={18} aria-hidden />}
                </IconButton>
              )}
              {FOLDER_ACTIONS[folder].map((action) => (
                <IconButton key={action} label={copy.actions[action]} onClick={() => onAction(action, uids)}>
                  {ACTION_ICONS[action]}
                </IconButton>
              ))}
            </>
          ) : (
            <>
              {canFilter && (
                <button
                  type="button"
                  aria-pressed={unreadOnly}
                  onClick={() => setUnreadOnly(!unreadOnly)}
                  className={`focus-ring h-8 rounded-full border px-3 text-caption font-medium transition-colors pointer-coarse:h-10 ${
                    unreadOnly
                      ? 'border-primary bg-surface-alt text-primary'
                      : 'border-border text-text-700 hover:bg-surface-alt'
                  }`}
                >
                  {text.unreadOnly}
                </button>
              )}
              <span role="status" className="ml-auto pr-2 text-caption text-text-500 tabular-nums">
                {status === 'ready' && total > 0 && fill(query ? text.found : copy.nav.count, { n: total })}
              </span>
            </>
          )}
        </div>
      </header>

      {syncError && status === 'ready' && (
        <p role="status" className="flex items-center gap-2 border-b border-border bg-sand-tint px-4 py-2 text-caption text-sand-text">
          <CloudAlert size={15} aria-hidden className="shrink-0" />
          <span>
            {copy.errors[syncError]}{' '}
            {lastSync && fill(text.refreshed, { time: formatAzTime(lastSync) })}
          </span>
        </p>
      )}

      {arrived.length > 0 && !arrivedInView && (
        <div className="relative z-10 h-0">
          <button
            type="button"
            onClick={showArrived}
            className="press focus-ring absolute top-2 left-1/2 flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-4 text-caption font-semibold whitespace-nowrap text-white shadow-float pointer-coarse:h-11"
          >
            <ArrowUp size={15} aria-hidden />
            {text.arrived}
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={noteScroll}
        className="scrollbar-thin relative min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
        aria-busy={status === 'loading'}
      >
        {status === 'loading' && <ListSkeleton />}
        {status === 'error' && (
          <ErrorState message={copy.errors[error ?? 'unknown']} onRetry={() => void loadList()} className="px-4 pt-16!" />
        )}
        {status === 'ready' && messages.length === 0 && !nextBefore && <EmptyList folder={folder} query={query} unreadOnly={unreadOnly} />}
        {messages.length > 0 && (
          <ul
            ref={listRef}
            id="mail-list"
            aria-label={`${text.label}: ${copy.folders[folder]}`}
            onKeyDown={onKeyDown}
            onFocus={(e) => {
              const uid = (e.target as HTMLElement).closest<HTMLElement>('li[data-uid]')?.dataset.uid;
              if (uid) setFocusUid(Number(uid));
            }}
          >
            {messages.map((message) => (
              <Row
                key={message.uid}
                message={message}
                folder={folder}
                uidValidity={uidValidity}
                open={message.uid === openUid}
                busy={message.uid === busyUid}
                selected={selected.has(message.uid)}
                inTabOrder={message.uid === tabUid}
                onOpen={onOpen}
              />
            ))}
          </ul>
        )}
        {status === 'ready' && moreFailed && (
          <ErrorState message={text.moreFailed} onRetry={() => void loadMore()} retrying={loadingMore} className="px-4" />
        )}
        {status === 'ready' && nextBefore && !moreFailed && messages.length > 0 && (
          <div className="flex justify-center p-4 pb-24 md:pb-4">
            <Button type="button" variant="secondary" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
              {text.loadMore}
            </Button>
          </div>
        )}
        {/* Room for the phone's floating «Yeni məktub» button. */}
        {status === 'ready' && !nextBefore && messages.length > 0 && <div className="h-24 md:hidden" />}
      </div>
    </>
  );
}

function SearchBox() {
  const [value, setValue] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  function change(next: string, now = false) {
    setValue(next);
    clearTimeout(timer.current);
    if (now) setSearch(next.trim());
    else timer.current = setTimeout(() => setSearch(next.trim()), SEARCH_DELAY_MS);
  }

  return (
    <form
      role="search"
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        change(value, true);
      }}
    >
      <Search size={16} aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-500" />
      <Input
        ref={inputRef}
        type="text"
        size="sm"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-label={text.search}
        placeholder={text.search}
        value={value}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            change('', true);
          }
        }}
        className="px-9! py-0"
      />
      {value && (
        <button
          type="button"
          aria-label={text.clearSearch}
          onClick={() => {
            change('', true);
            inputRef.current?.focus();
          }}
          className="focus-ring-inset absolute top-0 right-0 flex size-11 items-center justify-center rounded-sm text-text-500 hover:text-text-900"
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </form>
  );
}

const Row = memo(function Row({
  message,
  folder,
  uidValidity,
  open,
  busy,
  selected,
  inTabOrder,
  onOpen,
}: {
  message: MailSummary;
  folder: FolderSlug;
  uidValidity: number;
  open: boolean;
  busy: boolean;
  selected: boolean;
  inTabOrder: boolean;
  onOpen: (message: MailSummary) => void;
}) {
  const outgoing = folder === 'sent' || folder === 'drafts';
  const who = outgoing
    ? message.to.length
      ? fill(text.to, { names: message.to.map(displayName).join(', ') })
      : text.noRecipient
    : message.from
      ? displayName(message.from)
      : text.noSender;
  const subject = message.subject.trim() || text.noSubject;
  const unread = !message.seen && !outgoing;
  const tabIndex = inTabOrder ? 0 : -1;

  function handleClick(e: MouseEvent) {
    // Leave "open in a new tab" to the browser.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onOpen(message);
  }

  return (
    <li
      data-uid={message.uid}
      className={`flex border-b border-border-soft transition-colors ${
        open || selected ? 'bg-surface-alt' : 'bg-surface hover:bg-bg'
      }`}
    >
      <label className="flex w-11 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          tabIndex={tabIndex}
          aria-label={fill(text.select, { subject })}
          checked={selected}
          onChange={() => toggleSelected(message.uid)}
          className="size-4 cursor-pointer accent-primary"
        />
      </label>
      <Link
        to={`/${folder}/${uidValidity}-${message.uid}`}
        tabIndex={tabIndex}
        draggable={false}
        aria-current={open ? 'true' : undefined}
        aria-busy={busy || undefined}
        onClick={handleClick}
        className="focus-ring-inset min-w-0 flex-1 rounded-sm py-2.5"
      >
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-body-sm ${unread ? 'font-bold text-text-900' : 'text-text-700'}`}>
            {unread && <span className="sr-only">{text.unreadMark}. </span>}
            {who}
          </span>
          <time
            dateTime={message.date}
            title={longDate(message.date)}
            className={`shrink-0 text-caption tabular-nums ${unread ? 'font-semibold text-primary' : 'text-text-500'}`}
          >
            {shortDate(message.date)}
          </time>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          {message.answered && (
            <Reply size={14} role="img" aria-label={text.answered} className="shrink-0 text-text-500" />
          )}
          <span
            className={`min-w-0 flex-1 truncate text-body-sm ${unread ? 'font-semibold text-text-900' : 'text-text-500'} ${
              message.subject.trim() ? '' : 'italic'
            }`}
          >
            {subject}
          </span>
          {busy && <Loader2 size={14} aria-hidden className="shrink-0 animate-spin text-primary motion-reduce:animate-none" />}
          {message.hasAttachments && (
            <Paperclip size={14} role="img" aria-label={text.attachment} className="shrink-0 text-text-500" />
          )}
        </span>
      </Link>
      <button
        type="button"
        tabIndex={tabIndex}
        aria-pressed={message.flagged}
        aria-label={message.flagged ? text.unstar : text.star}
        title={message.flagged ? text.unstar : text.star}
        onClick={() => void changeFlags(folder, uidValidity, [message.uid], { flagged: !message.flagged })}
        className="press focus-ring-inset flex w-11 shrink-0 items-center justify-center rounded-sm text-text-400 hover:text-sand-text"
      >
        <Star size={17} aria-hidden className={message.flagged ? 'fill-sand text-sand' : ''} />
      </button>
    </li>
  );
});

function ListSkeleton() {
  return (
    <div>
      {Array.from({ length: 9 }, (_, i) => (
        <div key={i} className="flex h-[63px] items-center gap-3 border-b border-border-soft px-3.5">
          <Skeleton className="size-4 shrink-0" rounded="rounded-[4px]" />
          <div className="flex-1">
            <div className="flex justify-between gap-6">
              <Skeleton className={`h-3.5 ${i % 3 ? 'w-32' : 'w-40'}`} />
              <Skeleton className="h-3 w-10" />
            </div>
            <Skeleton className={`mt-2.5 h-3 ${i % 2 ? 'w-3/4' : 'w-1/2'}`} />
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyList({ folder, query, unreadOnly }: { folder: FolderSlug; query: string; unreadOnly: boolean }) {
  const { title, text: line } = copy.empty[query ? 'search' : unreadOnly ? 'unread' : folder];
  return <EmptyState icon={query ? <SearchX size={22} /> : <Inbox size={22} />} title={title} text={line} className="px-6 pt-16!" />;
}

