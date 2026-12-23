import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { PenLine } from 'lucide-react';
import { toast } from 'sonner';
import MobileDrawer from '../components/MobileDrawer';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import copy from '../data/mail.json';
import { FOLDER_SLUGS, fetchMailMessage, mailErrorCode, type FolderSlug, type MailMessage, type MailSummary } from '../lib/mailService';
import { useAdminStore } from '../store/useAdminStore';
import ComposePanel from './ComposePanel';
import FolderNav from './FolderNav';
import MessageList from './MessageList';
import MessageReader from './MessageReader';
import ProblemState from './ProblemState';
import SignatureDialog from './SignatureDialog';
import {
  closeLetter,
  editDraft,
  forward,
  hasUnsavedWork,
  isDirty,
  openLetter,
  replyTo,
  scheduleAutosave,
  setMinimised,
  useCompose,
} from './composeStore';
import { focusRow } from './focusRow';
import { fill } from './format';
import { closeMessage, deleteMessages, loadFolders, loadList, openMessage, showFolder, sync, useMailbox } from './mailboxStore';
import { runMove, type ActionKey } from './messageActions';
import { isCurrentSession, mailToken } from './session';
import { loadSignatures } from './signatureStore';
import { useMediaQuery } from './useMediaQuery';

const POLL_MS = 60_000;
/** Marks the history entry of a full-screen letter (phones and tablets). */
const LETTER_HASH = '#mektub';

interface EntryState {
  /** The entry before this one is the list, so "back" can really go back. */
  fromList?: boolean;
  letterEntry?: boolean;
}

/** `/:folder/:uidValidity-:uid`. The validity is part of the address, so an
 *  old link can never open a different message that got the same uid. */
function parseMessageKey(key: string | undefined) {
  const match = /^(\d+)-(\d+)$/.exec(key ?? '');
  return match ? { uidValidity: Number(match[1]), uid: Number(match[2]) } : null;
}

export default function MailShell() {
  const params = useParams();
  const known = (FOLDER_SLUGS as readonly string[]).includes(params.folder ?? '');
  const ref = parseMessageKey(params.message);
  if (!known) return <Navigate to="/inbox" replace />;
  if (params.message && !ref) return <Navigate to={`/${params.folder}`} replace />;
  return <Shell folder={params.folder as FolderSlug} uid={ref?.uid ?? null} uidValidity={ref?.uidValidity ?? null} />;
}

function Shell({ folder, uid, uidValidity }: { folder: FolderSlug; uid: number | null; uidValidity: number | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const entry = location.state as EntryState | null;
  const docked = useMediaQuery('(min-width: 1024px)');
  const [menuOpen, setMenuOpen] = useState(false);
  const [signaturesOpen, setSignaturesOpen] = useState(false);
  const [toDelete, setToDelete] = useState<number[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyDraft, setBusyDraft] = useState<number | null>(null);

  const status = useMailbox((s) => s.status);
  const error = useMailbox((s) => s.error);
  const hasMessage = useMailbox((s) => !!s.open?.message);
  const refreshing = useMailbox((s) => s.refreshing);
  const newMail = useMailbox((s) => s.newMail);
  const unread = useMailbox((s) => s.folders?.find((f) => f.slug === 'inbox')?.unread ?? 0);

  // ---- What the address says is what is shown ----
  useEffect(() => {
    void loadFolders();
    void loadSignatures();
  }, []);
  useEffect(() => showFolder(folder), [folder]);
  useEffect(() => {
    if (uid !== null && uidValidity !== null) void openMessage({ folder, uid, uidValidity });
    else closeMessage();
  }, [folder, uid, uidValidity]);

  useEffect(() => {
    document.title = unread > 0 ? `(${unread}) ${copy.title}` : copy.title;
  }, [unread]);

  // ---- New mail: every minute, and on coming back after longer than that ----
  useEffect(() => {
    let last = Date.now();
    const check = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < POLL_MS - 1000) return;
      last = Date.now();
      void sync();
    };
    const timer = setInterval(check, POLL_MS);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  // ---- Focus: back in the list, continue from the message just read ----
  const lastUid = useRef<number | null>(null);
  useEffect(() => {
    if (uid === null && lastUid.current !== null) {
      const list = document.getElementById('mail-list');
      const active = document.activeElement;
      // On the reader (about to empty), or already nowhere. Not if the user has
      // moved on to the folders, the search or a letter.
      const lost = !active || active === document.body || !!active.closest('main') || active.getClientRects().length === 0;
      if (lost && !focusRow(list, lastUid.current)) list?.querySelector<HTMLElement>('li a[tabindex="0"]')?.focus();
    }
    lastUid.current = uid;
  }, [uid]);

  const goToList = useCallback(() => {
    if ((entry?.fromList ?? false) && uid !== null) navigate(-1);
    else navigate(`/${folder}`, { replace: true });
  }, [entry, folder, navigate, uid]);

  // ---- The letter -----------------------------------------------------------
  const letter = useCompose((s) => s.letter);
  const onLetterEntry = location.hash === LETTER_HASH;
  const wasOnLetterEntry = useRef(onLetterEntry);
  const leftKey = useRef('');

  const pushLetterEntry = useCallback(() => {
    navigate({ pathname: location.pathname, hash: LETTER_HASH }, { state: { ...entry, letterEntry: true } });
  }, [entry, location.pathname, navigate]);

  useEffect(() => {
    const was = wasOnLetterEntry.current;
    wasOnLetterEntry.current = onLetterEntry;
    if (was && !onLetterEntry && letter?.viaHistory) {
      // The Back button: save and close, or stay if that fails.
      void closeLetter().then((closed) => {
        if (!closed) pushLetterEntry();
      });
    } else if (onLetterEntry && !letter && leftKey.current !== location.key) {
      // Closed from the page, or the entry came back after a reload.
      leftKey.current = location.key;
      if (entry?.letterEntry) navigate(-1);
      else navigate(location.pathname, { replace: true });
    }
  }, [entry, letter, location.key, location.pathname, navigate, onLetterEntry, pushLetterEntry]);

  /** Opens a letter; on phones and tablets it gets its own history entry. */
  async function write(open: (viaHistory: boolean) => Promise<boolean>) {
    setMenuOpen(false);
    if ((await open(!docked)) && !docked) pushLetterEntry();
  }

  const compose = () => write((via) => openLetter('new', {}, via));

  // A letter that survived an expired session is saved now that we can.
  useEffect(() => {
    const left = useCompose.getState().letter;
    if (left && isDirty(left)) scheduleAutosave();
  }, []);

  const unsaved = !!letter && (hasUnsavedWork(letter) || letter.phase === 'sending');
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  // ---- Actions ----------------------------------------------------------------
  const open = useCallback(
    async (message: MailSummary) => {
      const validity = useMailbox.getState().uidValidity;
      if (folder !== 'drafts') {
        // From one message to the next is one step in the history, not many.
        navigate(`/${folder}/${validity}-${message.uid}`, {
          replace: uid !== null,
          state: { fromList: uid === null ? true : entry?.fromList },
        });
        return;
      }
      // A draft opens straight in the editor.
      const current = useCompose.getState().letter;
      if (current?.draft?.uid === message.uid && current.draft.uidValidity === validity) return setMinimised(false);
      const token = mailToken();
      setBusyDraft(message.uid);
      try {
        const draft = await fetchMailMessage({ folder, uid: message.uid, uidValidity: validity }, token);
        if (!isCurrentSession(token)) return;
        if ((await editDraft(draft, !docked)) && !docked) pushLetterEntry();
      } catch (err) {
        const code = mailErrorCode(err);
        if (code !== 'unauthorized') toast.error(copy.errors[code]);
        if (code === 'not_found' || code === 'stale') void sync();
      } finally {
        setBusyDraft(null);
      }
    },
    [docked, entry, folder, navigate, pushLetterEntry, uid],
  );

  function act(action: ActionKey, uids: number[]) {
    if (action === 'delete') return setToDelete(uids);
    const validity = uid !== null && uids.includes(uid) ? uidValidity! : useMailbox.getState().uidValidity;
    runMove(action, folder, validity, uids);
    if (uid !== null && uids.includes(uid)) goToList();
  }

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    const isOpen = uid !== null && toDelete.includes(uid);
    const ok = await deleteMessages(folder, isOpen ? uidValidity! : useMailbox.getState().uidValidity, toDelete);
    setDeleting(false);
    if (!ok) return;
    setToDelete(null);
    toast.success(copy.done.deleted);
    if (isOpen) goToList();
  }

  async function signOut() {
    setMenuOpen(false);
    // The open letter goes to drafts first; if it can't, stay.
    if (!(await closeLetter())) return;
    useAdminStore.getState().logoutAdmin();
    navigate('/inbox', { replace: true });
  }

  function manageSignatures() {
    setMenuOpen(false);
    setSignaturesOpen(true);
  }

  const nav = { active: folder, onCompose: () => void compose(), onSignatures: manageSignatures, onSignOut: () => void signOut() };
  const reading = uid !== null;
  const source = { folder, uid: uid ?? 0, uidValidity: uidValidity ?? 0 };

  return (
    <div className="flex h-dvh overflow-hidden bg-surface pt-[env(safe-area-inset-top)] text-text-900">
      <aside className="hidden w-[72px] shrink-0 md:block xl:w-60">
        <FolderNav {...nav} rail />
      </aside>
      <MobileDrawer open={menuOpen} onClose={() => setMenuOpen(false)} label={copy.nav.label}>
        <FolderNav {...nav} />
      </MobileDrawer>

      {status === 'error' && !hasMessage ? (
        <ProblemState
          code={error ?? 'unknown'}
          retrying={refreshing}
          onRetry={() => {
            void loadFolders();
            void loadList();
            if (uid !== null && uidValidity !== null) void openMessage({ folder, uid, uidValidity });
          }}
          onSignOut={() => void signOut()}
        />
      ) : (
        <>
          <section
            aria-label={copy.list.label}
            className={`relative w-full min-w-0 shrink-0 flex-col border-border md:flex md:w-80 md:border-r lg:w-[340px] xl:w-[400px] ${
              reading ? 'hidden' : 'flex'
            }`}
          >
            <MessageList
              folder={folder}
              openUid={uid}
              busyUid={busyDraft}
              onOpenMenu={() => setMenuOpen(true)}
              onOpen={open}
              onAction={act}
            />
            <button
              type="button"
              onClick={() => void compose()}
              className="press focus-ring absolute right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] flex h-13 items-center gap-2 rounded-full bg-primary px-5 text-body-sm font-semibold text-white shadow-float md:hidden"
            >
              <PenLine size={18} aria-hidden />
              {copy.nav.compose}
            </button>
          </section>

          <main
            aria-label={copy.reader.label}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && reading && !e.defaultPrevented) {
                e.preventDefault();
                goToList();
              }
            }}
            className={`min-w-0 flex-1 flex-col ${reading ? 'flex' : 'hidden md:flex'}`}
          >
            <MessageReader
              onBack={goToList}
              onAction={act}
              onReply={(message: MailMessage, all) => void write((via) => replyTo(message, source, all, via))}
              onForward={(message) => void write((via) => forward(message, source, via))}
              onEditDraft={(message) => void write((via) => editDraft(message, via))}
              onMailTo={(email) => void write((via) => openLetter('new', { to: [{ name: '', email }] }, via))}
            />
          </main>
        </>
      )}

      <ComposePanel docked={docked} onManageSignatures={manageSignatures} />
      <SignatureDialog open={signaturesOpen} onClose={() => setSignaturesOpen(false)} />

      <ConfirmDialog
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
        title={
          toDelete && toDelete.length > 1
            ? fill(copy.confirmDelete.titleMany, { n: toDelete.length })
            : copy.confirmDelete.titleOne
        }
        text={copy.confirmDelete.text}
        confirmLabel={copy.confirmDelete.confirm}
        tone="danger"
        loading={deleting}
      />

      <p role="status" className="sr-only">
        {newMail !== null && fill(copy.list.newMail, { n: newMail })}
      </p>
    </div>
  );
}
