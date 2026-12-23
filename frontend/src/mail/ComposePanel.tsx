import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Paperclip, Send, Trash2, X } from 'lucide-react';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import { trapTab, useEscapeToClose, useScrollLock } from '../components/ui/useOverlay';
import copy from '../data/mail.json';
import { formatAzTime } from '../lib/date';
import IconButton from './IconButton';
import RecipientInput from './RecipientInput';
import SignaturePicker from './SignaturePicker';
import {
  MAX_ATTACHMENTS_BYTES,
  addFiles,
  attachmentsSize,
  checkLetter,
  closeLetter,
  discardLetter,
  dismissCloseFailed,
  dropLetter,
  edit,
  hasUnsavedWork,
  letterTitle,
  removeAttachment,
  saveDraft,
  sendLetter,
  setMinimised,
  useCompose,
  type Letter,
} from './composeStore';
import { fileSize, fill } from './format';

const text = copy.compose;

/** The letter being written: a panel docked to the corner on desktops, so
 *  other mail stays readable, and the whole screen on phones and tablets. */
export default function ComposePanel({ docked, onManageSignatures }: { docked: boolean; onManageSignatures: () => void }) {
  const letter = useCompose((s) => s.letter);
  return letter ? <Panel key={letter.id} letter={letter} docked={docked} onManageSignatures={onManageSignatures} /> : null;
}

function Panel({ letter, docked, onManageSignatures }: { letter: Letter; docked: boolean; onManageSignatures: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [showCc, setShowCc] = useState(letter.cc.length > 0);
  const [showBcc, setShowBcc] = useState(letter.bcc.length > 0);
  const [confirm, setConfirm] = useState<'discard' | 'subject' | 'resend' | null>(null);
  const [dragging, setDragging] = useState(false);
  const busy = letter.phase !== 'editing';
  const minimised = letter.minimised && docked;

  useScrollLock(!docked);
  useEscapeToClose(!docked && !confirm && !letter.closeFailed, () => void closeLetter());

  // A signature put in or taken out must not move the caret: the browser would
  // send it to the end of the text.
  const caret = useRef({ start: 0, end: 0, text: letter.text });
  useLayoutEffect(() => {
    const area = textRef.current;
    const was = caret.current;
    if (!area || was.text === letter.text) return;
    const moved = (at: number) => shiftedIndex(was.text, letter.text, at);
    area.setSelectionRange(moved(was.start), moved(was.end));
    caret.current = { start: area.selectionStart, end: area.selectionEnd, text: letter.text };
  }, [letter.text]);
  const keepCaret = (area: HTMLTextAreaElement) => {
    caret.current = { start: area.selectionStart, end: area.selectionEnd, text: area.value };
  };

  // A reply starts above the quote; a new letter starts at its recipient. In
  // both, the caret in the text waits above the signature.
  const startAtText = letter.to.length > 0;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    textRef.current?.setSelectionRange(0, 0);
    if (startAtText) {
      textRef.current?.focus({ preventScroll: true });
      if (textRef.current) textRef.current.scrollTop = 0;
    } else {
      panel?.querySelector<HTMLElement>('[data-field="to"]')?.focus({ preventScroll: true });
    }
    return () => {
      // Only if focus was lost with the panel, not if the user moved on.
      const active = document.activeElement;
      if ((!active || active === document.body || panel?.contains(active)) && opener?.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
    // Once, when the letter opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function trySend() {
    if (busy || !checkLetter()) return;
    if (letter.maybeSent) setConfirm('resend');
    else if (!letter.subject.trim()) setConfirm('subject');
    else void sendLetter();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      trySend();
    } else if (e.key === 'Escape' && docked && !e.defaultPrevented) {
      e.preventDefault();
      void closeLetter();
    } else if (!docked) {
      trapTab(e);
    }
  }

  function onDrop(e: DragEvent) {
    setDragging(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  }

  const showCcRow = showCc || letter.cc.length > 0;
  const showBccRow = showBcc || letter.bcc.length > 0;

  return (
    <>
      <div
        ref={panelRef}
        data-letter
        role="dialog"
        aria-modal={docked ? undefined : true}
        aria-label={text[letter.mode]}
        aria-busy={busy}
        onKeyDown={onKeyDown}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={onDrop}
        className={`fixed z-40 flex flex-col bg-surface ${
          docked
            ? `right-6 bottom-0 w-[560px] overflow-hidden rounded-t-md border border-b-0 border-border shadow-float ${
                minimised ? 'h-12' : 'h-[min(640px,calc(100dvh-2rem))]'
              }`
            : 'inset-0 h-dvh'
        }`}
      >
        <header
          className={`flex shrink-0 items-center gap-1 border-b border-border pr-1 pl-4 ${
            docked ? 'h-12 bg-surface-alt' : 'h-14 pt-[env(safe-area-inset-top)] box-content'
          }`}
        >
          <h2 className="min-w-0 flex-1 truncate font-display text-body-sm font-semibold text-text-900">
            {minimised ? letterTitle(letter) : text[letter.mode]}
          </h2>
          {!minimised && <SaveStatus letter={letter} />}
          {docked && (
            <IconButton
              label={minimised ? text.expand : text.minimise}
              aria-expanded={!minimised}
              onClick={() => setMinimised(!minimised)}
            >
              {minimised ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
            </IconButton>
          )}
          <IconButton label={text.close} disabled={busy} onClick={() => void closeLetter()}>
            <X size={18} aria-hidden />
          </IconButton>
        </header>

        {/* Kept mounted while minimised, so nothing typed or scrolled is lost. */}
        <div inert={minimised} className={`min-h-0 flex-1 flex-col ${minimised ? 'hidden' : 'flex'}`}>
          <div className="scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            <RecipientInput
              field="to"
              list={letter.to}
              refused={letter.refused}
              pending={letter.pending.to}
              disabled={busy}
              trailing={
                <span className="flex shrink-0">
                  {!showCcRow && <CopyButton label={text.showCc} short={text.cc} onClick={() => setShowCc(true)} />}
                  {!showBccRow && <CopyButton label={text.showBcc} short={text.bcc} onClick={() => setShowBcc(true)} />}
                </span>
              }
            />
            {showCcRow && <RecipientInput field="cc" list={letter.cc} refused={letter.refused} pending={letter.pending.cc} disabled={busy} />}
            {showBccRow && <RecipientInput field="bcc" list={letter.bcc} refused={letter.refused} pending={letter.pending.bcc} disabled={busy} />}
            <input
              type="text"
              aria-label={text.subject}
              placeholder={text.subject}
              maxLength={500}
              disabled={busy}
              value={letter.subject}
              onChange={(e) => edit({ subject: e.target.value })}
              className="h-11 shrink-0 border-b border-border-soft bg-transparent px-4 text-body-sm font-medium text-text-900 outline-none placeholder:font-normal placeholder:text-text-400"
            />
            <textarea
              ref={textRef}
              aria-label={text.text}
              placeholder={text.textPlaceholder}
              disabled={busy}
              value={letter.text}
              onChange={(e) => {
                keepCaret(e.target);
                edit({ text: e.target.value });
              }}
              onSelect={(e) => keepCaret(e.currentTarget)}
              className="scrollbar-thin block min-h-40 w-full flex-1 resize-none bg-transparent px-4 py-3 text-body text-text-900 outline-none placeholder:text-text-400"
            />
            {letter.attachments.length > 0 && <AttachmentList letter={letter} disabled={busy} />}
          </div>

          {letter.error && (
            <p role="alert" className="scrollbar-thin flex max-h-32 shrink-0 items-start gap-2 overflow-y-auto bg-error-tint px-4 py-2.5 text-body-sm font-medium text-error">
              <AlertCircle size={16} aria-hidden className="mt-0.5 shrink-0" />
              <span className="[overflow-wrap:anywhere]">{letter.error}</span>
            </p>
          )}

          <footer className="flex shrink-0 items-center gap-1 border-t border-border px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <Button
              type="button"
              size="sm"
              disabled={busy && letter.phase !== 'sending'}
              loading={letter.phase === 'sending'}
              loadingLabel={text.sending}
              onClick={trySend}
            >
              <Send size={16} aria-hidden />
              {text.send}
            </Button>
            <IconButton label={text.attach} disabled={busy} onClick={() => fileRef.current?.click()} className="ml-1">
              <Paperclip size={18} aria-hidden />
            </IconButton>
            <SignaturePicker letter={letter} disabled={busy} onManage={onManageSignatures} />
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <span className="flex-1" />
            <IconButton
              label={text.discard}
              disabled={busy}
              onClick={() => {
                if (letter.draft || hasUnsavedWork(letter)) setConfirm('discard');
                else dropLetter();
              }}
            >
              <Trash2 size={18} aria-hidden />
            </IconButton>
          </footer>
        </div>

        {dragging && !minimised && (
          <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-md border-2 border-dashed border-primary bg-surface/90 text-body font-semibold text-primary">
            {text.dropHere}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirm === 'subject'}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void sendLetter();
        }}
        title={text.emptySubject.title}
        text={text.emptySubject.text}
        confirmLabel={text.emptySubject.confirm}
      />
      <ConfirmDialog
        open={confirm === 'resend'}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void sendLetter();
        }}
        title={text.resend.title}
        text={text.resend.text}
        confirmLabel={text.resend.confirm}
      />
      <ConfirmDialog
        open={confirm === 'discard'}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void discardLetter();
        }}
        title={text.discardConfirm.title}
        text={text.discardConfirm.text}
        confirmLabel={text.discardConfirm.confirm}
        tone="danger"
      />
      <ConfirmDialog
        open={letter.closeFailed}
        onClose={dismissCloseFailed}
        onConfirm={dropLetter}
        title={text.closeFailed.title}
        text={text.closeFailed.text}
        cancelLabel={text.closeFailed.keep}
        confirmLabel={text.closeFailed.drop}
        tone="danger"
      />
    </>
  );
}

/** Where `at` in `from` is in `to`, the same text with one passage changed. */
function shiftedIndex(from: string, to: string, at: number): number {
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  if (at <= head) return at;
  let tail = 0;
  while (tail < from.length - head && tail < to.length - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  return Math.max(head, at >= from.length - tail ? at + to.length - from.length : head);
}

function CopyButton({ label, short, onClick }: { label: string; short: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="focus-ring-inset h-9 rounded-sm px-1.5 text-caption font-medium text-text-500 hover:text-primary"
    >
      {short}
    </button>
  );
}

function SaveStatus({ letter }: { letter: Letter }) {
  if (letter.saveState === 'error') {
    return (
      <span role="status" className="flex shrink-0 items-center gap-1.5 text-caption text-error">
        {text.saveFailed}
        <button
          type="button"
          onClick={() => void saveDraft()}
          disabled={letter.phase !== 'editing'}
          className="focus-ring h-9 rounded-sm font-semibold underline underline-offset-2"
        >
          {text.retrySave}
        </button>
      </span>
    );
  }
  return (
    <span role="status" className="shrink-0 text-caption text-text-500 tabular-nums">
      {letter.saveState === 'saving' && text.saving}
      {letter.saveState === 'saved' && letter.savedAt && fill(text.saved, { time: formatAzTime(letter.savedAt) })}
    </span>
  );
}

function AttachmentList({ letter, disabled }: { letter: Letter; disabled: boolean }) {
  return (
    <div className="shrink-0 border-t border-border-soft px-4 py-2">
      <ul className="flex flex-col gap-1">
        {letter.attachments.map((a) => (
          <li
            key={a.id}
            className={`flex items-center gap-2 rounded-sm pl-3 text-body-sm ${a.missing ? 'bg-error-tint text-error' : 'bg-bg text-text-900'}`}
          >
            <Paperclip size={14} aria-hidden className="shrink-0 opacity-60" />
            <span className="min-w-0 flex-1 truncate" title={a.name}>
              {a.name}
              {a.missing && <span className="block truncate text-caption">{text.missingAttachment}</span>}
            </span>
            <span className="shrink-0 text-caption text-text-500 tabular-nums">{fileSize(a.size)}</span>
            <IconButton label={fill(text.removeAttachment, { name: a.name })} disabled={disabled} onClick={() => removeAttachment(a.id)}>
              <X size={15} aria-hidden />
            </IconButton>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-caption text-text-500 tabular-nums">
        {fill(text.attachmentTotal, { size: fileSize(attachmentsSize(letter.attachments)), max: fileSize(MAX_ATTACHMENTS_BYTES) })}
      </p>
    </div>
  );
}
