import { create } from 'zustand';
import { toast } from 'sonner';
import copy from '../data/mail.json';
import {
  MailApiError,
  deleteMail,
  fetchMailMessage,
  mailErrorCode,
  saveMailDraft,
  sendMail,
  type DraftRef,
  type MailAddress,
  type MailMessage,
  type MessageRef,
  type OutgoingMail,
  type SignatureChoice,
} from '../lib/mailService';
import { displayName, fill, fileSize, fullAddress, isEmail, longDate, mailboxString, parseAddresses, sameEmail } from './format';
import { markAnswered, sync, useMailbox } from './mailboxStore';
import { isCurrentSession, mailOwner, mailToken, ownerOf } from './session';
import { useAdminStore } from '../store/useAdminStore';
import { ensureSignatures, useSignatures } from './signatureStore';
import { putSignature, signatureState, type Signature, type SignatureState } from './signatureText';

/** The letter being written. It lives outside React on purpose: it must
 *  outlast the page around it (an expired session swaps in the login form,
 *  and the text has to be there again afterwards), but only for the admin who
 *  wrote it.
 *
 *  Attachments are either a local `file`, or a `ref` to one already on the
 *  server. Saving a draft moves them all into the new draft and deletes the
 *  old one, so after each save the refs are read back from the server
 *  (`remapIds` holds the ones still waiting for that). */

export const MAX_ATTACHMENTS_BYTES = 20 * 1024 * 1024;
const MAX_RECIPIENTS = 50;
const MAX_SUBJECT = 500;
const MAX_TEXT = 200_000;
const MAX_QUOTE = 100_000;
const AUTOSAVE_MS = 4000;

export type RecipientField = 'to' | 'cc' | 'bcc';
export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'draft';

export interface ComposeAttachment {
  id: number;
  name: string;
  size: number;
  file?: File;
  ref?: MessageRef & { index: number };
  /** The server copy is gone and there is no local file to send instead. */
  missing?: boolean;
}

export interface Letter {
  id: number;
  /** The admin who opened it (`mailOwner`). */
  owner: string;
  mode: ComposeMode;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  /** Typed into a recipient field but not turned into a chip yet. */
  pending: Record<RecipientField, string>;
  subject: string;
  text: string;
  attachments: ComposeAttachment[];
  /** The signature put into the text, as it was then. It may have been edited
   *  or deleted there since; `letterSignature` looks. */
  signature: Signature | null;
  /** The text the letter opened with, while the signatures are still loading. */
  awaitingSignature: string | null;
  inReplyTo?: string;
  references?: string[];
  replyTo?: MessageRef;
  draft: DraftRef | null;
  remapIds: number[] | null;

  revision: number;
  savedRevision: number;
  saveState: 'idle' | 'saving' | 'saved' | 'error';
  savedAt: Date | null;
  phase: 'editing' | 'sending' | 'closing' | 'discarding';
  error: string | null;
  /** An earlier attempt may have gone out: sending again has to be confirmed. */
  maybeSent: boolean;
  /** Addresses the mail server refused at the last attempt, in lower case. */
  refused: string[];
  /** Closing was asked for but the draft couldn't be saved. */
  closeFailed: boolean;
  minimised: boolean;
  /** Phones and tablets: the letter is its own history entry, so Back closes it. */
  viaHistory: boolean;
}

export const useCompose = create<{ letter: Letter | null }>(() => ({ letter: null }));

const current = () => useCompose.getState().letter;

let nextId = 1;
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let saving: Promise<boolean> | null = null;

/** Saved drafts of letters that may have gone out, so closing and reopening
 *  one doesn't lose the warning. Per admin; lasts as long as the page. */
const maybeSentDrafts = new Set<string>();
const draftKey = (owner: string, draft: DraftRef) => `${owner}/${draft.uidValidity}-${draft.uid}`;

/** Changes the letter if it is still the same one. */
function patch(id: number, change: Partial<Letter> | ((letter: Letter) => Partial<Letter>)) {
  useCompose.setState(({ letter }) =>
    letter?.id === id ? { letter: { ...letter, ...(typeof change === 'function' ? change(letter) : change) } } : {},
  );
}

export const isDirty = (letter: Letter) => letter.revision !== letter.savedRevision;

/** What may be in the text as a signature. */
function knownSignatures(letter: Pick<Letter, 'signature'>): Signature[] {
  const { data } = useSignatures.getState();
  const saved: Signature[] = data ? [{ kind: 'personal', text: data.personal }, { kind: 'shared', text: data.shared }] : [];
  // One may begin with the other, so the longer goes first.
  saved.sort((a, b) => b.text.length - a.text.length);
  return letter.signature ? [letter.signature, ...saved] : saved;
}

export const letterSignature = (letter: Letter): SignatureState => signatureState(letter.text, knownSignatures(letter));

/** A signature alone isn't a letter. */
function isBlank(letter: Letter) {
  return (
    !letter.to.length && !letter.cc.length && !letter.bcc.length && !letter.attachments.length &&
    !letter.subject.trim() && !putSignature(letter.text, knownSignatures(letter), null).trim() && !Object.values(letter.pending).some((p) => p.trim())
  );
}

/** Changes that closing would have to save. */
export const hasUnsavedWork = (letter: Letter) => isDirty(letter) && (!!letter.draft || !isBlank(letter));

// ---- Opening ------------------------------------------------------------------

type LetterStart = Partial<Pick<Letter, 'to' | 'cc' | 'bcc' | 'subject' | 'text' | 'attachments' | 'inReplyTo' | 'references' | 'replyTo' | 'draft' | 'maybeSent' | 'error'>>;

/** Opens a letter. One at a time: the current one is saved and closed first,
 *  and stays if that fails. */
export async function openLetter(mode: ComposeMode, start: LetterStart, viaHistory: boolean): Promise<boolean> {
  const token = mailToken();
  const existing = current();
  if (existing) {
    if (existing.phase !== 'editing' || !(await closeLetter())) {
      if (isCurrentSession(token)) toast.info(copy.compose.busy);
      return false;
    }
    // Another admin's by now.
    if (!isCurrentSession(token)) return false;
  }
  clearTimeout(autosaveTimer);
  ensureSignatures();
  // A draft has the signature it was saved with, or none on purpose.
  const signature = mode === 'draft' ? null : defaultSignature(mode);
  const waiting = mode !== 'draft' && !useSignatures.getState().data;
  const text = start.text ?? '';
  useCompose.setState({
    letter: {
      id: nextId++,
      owner: mailOwner(),
      mode,
      to: [],
      cc: [],
      bcc: [],
      pending: { to: '', cc: '', bcc: '' },
      subject: '',
      attachments: [],
      signature,
      awaitingSignature: waiting ? text : null,
      draft: null,
      remapIds: null,
      revision: 0,
      savedRevision: 0,
      saveState: 'idle',
      savedAt: null,
      phase: 'editing',
      error: null,
      maybeSent: false,
      refused: [],
      closeFailed: false,
      minimised: false,
      viaHistory,
      ...start,
      text: putSignature(text, [], signature),
    },
  });
  return true;
}

function defaultSignature(mode: ComposeMode): Signature | null {
  const { data } = useSignatures.getState();
  if (!data || data.default === 'none' || !data[data.default]) return null;
  if (mode !== 'new' && !data.useInReplies) return null;
  return { kind: data.default, text: data[data.default] };
}

/** Puts a signature in, swaps it, or takes it out. Does nothing to one the
 *  user has edited. */
function applySignature(signature: Signature | null) {
  const letter = current();
  if (!letter || letter.phase !== 'editing' || letterSignature(letter) === 'edited') return;
  const change = { text: putSignature(letter.text, knownSignatures(letter), signature), signature, awaitingSignature: null };
  // In a letter nobody has written in yet, this is nothing to save.
  if (letter.revision === 0 && !letter.draft) patch(letter.id, change);
  else edit(change);
}

export function setSignature(choice: SignatureChoice) {
  const { data } = useSignatures.getState();
  if (choice === 'none') applySignature(null);
  else if (data?.[choice]) applySignature({ kind: choice, text: data[choice] });
}

// The signatures arrived after the letter was opened: it still gets one, unless
// its text has been touched by then.
useSignatures.subscribe(({ data }, before) => {
  const letter = current();
  if (!data || before.data || !letter || letter.awaitingSignature === null) return;
  const signature = letter.text === letter.awaitingSignature ? defaultSignature(letter.mode) : null;
  if (signature) applySignature(signature);
  else patch(letter.id, { awaitingSignature: null });
});

function withPrefix(prefix: string, already: RegExp, subject: string) {
  const full = already.test(subject) ? subject : `${prefix} ${subject}`.trim();
  return [...full].slice(0, MAX_SUBJECT).join('');
}

function uniqueAddresses(list: MailAddress[], except: MailAddress[] = []): MailAddress[] {
  const seen = new Set(except.map((a) => a.email.toLowerCase()));
  return list.filter((a) => {
    const key = a.email.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Who a reply goes to. Our own address is never answered, and a reply to a
 *  letter we sent goes to the people it was sent to. */
export function replyRecipients(message: MailMessage, own: string, all: boolean): { to: MailAddress[]; cc: MailAddress[] } {
  const notOwn = (list: MailAddress[]) => list.filter((a) => !sameEmail(a.email, own));
  const sentByUs = !!message.from && sameEmail(message.from.email, own);
  const senders = message.replyTo.length ? message.replyTo : message.from ? [message.from] : [];
  let to = uniqueAddresses(notOwn(sentByUs ? message.to : senders));
  // A letter we sent only to ourselves: answering ourselves is all there is.
  if (!to.length) to = uniqueAddresses(sentByUs ? message.to : senders);
  if (!all) return { to, cc: [] };
  const rest = sentByUs ? message.cc : [...message.to, ...message.cc];
  return { to, cc: uniqueAddresses(notOwn(rest), to) };
}

function quoted(text: string): string {
  return text.slice(0, MAX_QUOTE).trimEnd().split(/\r?\n/).map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`)).join('\n');
}

export function replyTo(message: MailMessage, source: MessageRef, all: boolean, viaHistory: boolean) {
  const who = message.from ? fullAddress(message.from) : copy.list.noSender;
  const intro = fill(copy.compose.wrote, { date: longDate(message.date), who });
  return openLetter(
    all ? 'replyAll' : 'reply',
    {
      ...replyRecipients(message, useMailbox.getState().address, all),
      subject: withPrefix('Re:', /^re\s*:/i, message.subject),
      text: `\n\n${intro}\n${quoted(message.text)}`,
      ...threadOf(message),
      replyTo: source,
    },
    viaHistory,
  );
}

function threadOf(message: MailMessage) {
  if (!message.messageId) return {};
  return { inReplyTo: message.messageId, references: [...message.references, message.messageId] };
}

function serverAttachments(message: MailMessage, source: MessageRef): ComposeAttachment[] {
  return message.attachments.map((a) => ({ id: nextId++, name: a.filename, size: a.size, ref: { ...source, index: a.index } }));
}

export function forward(message: MailMessage, source: MessageRef, viaHistory: boolean) {
  const { reader } = copy;
  const header = [
    copy.compose.forwardHeader,
    `${reader.from}: ${message.from ? fullAddress(message.from) : copy.list.noSender}`,
    `${reader.date}: ${longDate(message.date)}`,
    `${copy.compose.subject}: ${message.subject}`,
    `${reader.to}: ${message.to.map(fullAddress).join(', ')}`,
    ...(message.cc.length ? [`${reader.cc}: ${message.cc.map(fullAddress).join(', ')}`] : []),
  ].join('\n');
  return openLetter(
    'forward',
    {
      subject: withPrefix('Fwd:', /^fwd?\s*:/i, message.subject),
      text: `\n\n${header}\n\n${message.text.slice(0, MAX_QUOTE)}`,
      attachments: serverAttachments(message, source),
    },
    viaHistory,
  );
}

export function editDraft(message: MailMessage, viaHistory: boolean) {
  const { uid, uidValidity } = message;
  const maybeSent = maybeSentDrafts.has(draftKey(mailOwner(), message));
  return openLetter(
    'draft',
    {
      to: message.to,
      cc: message.cc,
      bcc: message.bcc,
      subject: message.subject,
      text: message.text.replace(/\r\n?/g, '\n'),
      attachments: serverAttachments(message, { folder: 'drafts', uid, uidValidity }),
      draft: { uid, uidValidity },
      ...(message.inReplyTo && { inReplyTo: message.inReplyTo, references: message.references }),
      ...(message.replyTarget && { replyTo: message.replyTarget }),
      maybeSent,
      error: standingWarning({ maybeSent }),
    },
    viaHistory,
  );
}

// ---- Editing ------------------------------------------------------------------

/** Stays up while the letter is edited; other errors go with the first change. */
const standingWarning = (letter: Pick<Letter, 'maybeSent'>) => (letter.maybeSent ? copy.errors.maybe_sent : null);

type Editable = Partial<Pick<Letter, 'to' | 'cc' | 'bcc' | 'pending' | 'subject' | 'text' | 'attachments' | 'signature' | 'awaitingSignature'>>;

export function edit(change: Editable | ((letter: Letter) => Editable)) {
  const letter = current();
  if (!letter) return;
  patch(letter.id, (l) => ({ ...(typeof change === 'function' ? change(l) : change), revision: l.revision + 1, error: standingWarning(l) }));
  scheduleAutosave();
}

export function setMinimised(minimised: boolean) {
  const letter = current();
  if (letter) patch(letter.id, { minimised });
}

export function dismissCloseFailed() {
  const letter = current();
  if (letter) patch(letter.id, { closeFailed: false });
}

/** Turns what is typed in a recipient field into chips. */
export function commitRecipients(field: RecipientField, input?: string) {
  const letter = current();
  const text = input ?? letter?.pending[field];
  if (!letter || !text?.trim()) return;
  edit((l) => ({
    [field]: [...l[field], ...uniqueAddresses(parseAddresses(text), l[field])],
    pending: { ...l.pending, [field]: '' },
  }));
}

export const attachmentsSize = (list: ComposeAttachment[]) => list.reduce((sum, a) => sum + a.size, 0);

export function addFiles(files: File[]) {
  const letter = current();
  if (!letter || letter.phase !== 'editing') return;
  let size = attachmentsSize(letter.attachments);
  const added: ComposeAttachment[] = [];
  let error: string | null = null;
  for (const file of files) {
    if (size + file.size > MAX_ATTACHMENTS_BYTES) {
      error ??= fill(copy.compose.errors.fileTooLarge, { name: file.name, max: fileSize(MAX_ATTACHMENTS_BYTES) });
      continue;
    }
    size += file.size;
    added.push({ id: nextId++, name: file.name, size: file.size, file });
  }
  if (added.length) edit((l) => ({ attachments: [...l.attachments, ...added] }));
  if (error) patch(letter.id, { error });
}

export function removeAttachment(id: number) {
  edit((l) => ({ attachments: l.attachments.filter((a) => a.id !== id) }));
}

// ---- Saving -------------------------------------------------------------------

export function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const letter = current();
    if (letter?.phase === 'editing' && (letter.draft || !isBlank(letter))) void saveDraft();
  }, AUTOSAVE_MS);
}

function outgoing(letter: Letter): { message: OutgoingMail; files: File[]; sentIds: number[] } {
  const refs = letter.attachments.filter((a) => a.ref && !a.missing);
  const local = letter.attachments.filter((a) => !a.ref && a.file);
  const source = refs[0]?.ref;
  const recipients = (field: RecipientField) =>
    [...letter[field], ...parseAddresses(letter.pending[field]).filter((a) => isEmail(a.email))].map(mailboxString);
  return {
    message: {
      to: recipients('to'),
      cc: recipients('cc'),
      bcc: recipients('bcc'),
      subject: letter.subject.trim(),
      text: letter.text,
      ...(letter.inReplyTo && { inReplyTo: letter.inReplyTo, references: letter.references }),
      ...(letter.replyTo && { replyTo: letter.replyTo }),
      ...(letter.draft && { draft: letter.draft }),
      ...(source && {
        forwardAttachments: {
          folder: source.folder,
          uid: source.uid,
          uidValidity: source.uidValidity,
          indexes: refs.map((a) => a.ref!.index),
        },
      }),
    },
    files: local.map((a) => a.file!),
    sentIds: [...refs, ...local].map((a) => a.id),
  };
}

/** Points the attachments at the copies inside the draft just saved. */
async function remapAttachments(id: number, token: string) {
  const letter = current();
  if (letter?.id !== id || !letter.remapIds || !letter.draft) return;
  const source: MessageRef = { folder: 'drafts', ...letter.draft };
  const saved = (await fetchMailMessage(source, token)).attachments.slice();
  patch(id, (l) => {
    const refs = new Map<number, number>();
    const waiting = l.remapIds ?? [];
    for (const attachmentId of waiting) {
      const own = letter.attachments.find((a) => a.id === attachmentId);
      if (!own) continue;
      let at = saved.findIndex((s) => s.filename === own.name && s.size === own.size);
      if (at < 0) at = saved.findIndex((s) => s.filename === own.name);
      // The server may have cleaned the name up; both lists keep their order.
      if (at < 0 && saved.length) at = 0;
      if (at >= 0) refs.set(attachmentId, saved.splice(at, 1)[0].index);
    }
    return {
      remapIds: null,
      attachments: l.attachments.map((a) => {
        if (!waiting.includes(a.id)) return a;
        const index = refs.get(a.id);
        return index === undefined ? { ...a, ref: undefined, missing: !a.file } : { ...a, ref: { ...source, index } };
      }),
    };
  });
}

/** The message our attachments sit in (a draft or a forwarded one) is gone. Fall back to
 *  the local files; what has none is marked, so the user can see it. */
function dropServerCopies(id: number) {
  patch(id, (l) => ({
    draft: null,
    remapIds: null,
    attachments: l.attachments.map((a) => (a.file ? { ...a, ref: undefined } : { ...a, missing: true })),
  }));
}

const sourceGone = (err: unknown) => err instanceof MailApiError && (err.code === 'not_found' || err.code === 'stale');

async function saveOnce(id: number): Promise<boolean> {
  const token = mailToken();
  patch(id, { saveState: 'saving' });
  try {
    await remapAttachments(id, token);
    const letter = current();
    if (letter?.id !== id) return true;
    const { message, files, sentIds } = outgoing(letter);
    const draft = await saveMailDraft(message, files, token);
    if (letter.maybeSent) maybeSentDrafts.add(draftKey(letter.owner, draft));
    patch(id, {
      draft: { uid: draft.uid, uidValidity: draft.uidValidity },
      savedRevision: letter.revision,
      saveState: 'saved',
      savedAt: new Date(),
      remapIds: sentIds.length ? sentIds : null,
    });
    // If this fails, the next save or send does it first.
    await remapAttachments(id, token).catch(() => undefined);
    if (useMailbox.getState().folder === 'drafts') void sync();
    return true;
  } catch (err) {
    if (sourceGone(err)) dropServerCopies(id);
    patch(id, { saveState: 'error' });
    return false;
  }
}

/** Saves if anything changed. One save at a time; a second caller waits. */
export async function saveDraft(): Promise<boolean> {
  clearTimeout(autosaveTimer);
  while (saving) await saving;
  const letter = current();
  if (!letter || !isDirty(letter)) return true;
  saving = saveOnce(letter.id).finally(() => {
    saving = null;
  });
  const ok = await saving;
  // Typed while it was being saved.
  const after = current();
  if (ok && after?.id === letter.id && after.phase === 'editing' && isDirty(after)) scheduleAutosave();
  return ok;
}

// ---- Closing ------------------------------------------------------------------

function clearLetter(id: number) {
  if (current()?.id !== id) return;
  clearTimeout(autosaveTimer);
  useCompose.setState({ letter: null });
}

/** Saves the draft and closes. Returns false (letter still open) if saving
 *  failed; the page then asks what to do. */
export async function closeLetter(): Promise<boolean> {
  const letter = current();
  if (!letter) return true;
  if (letter.phase !== 'editing') return false;
  if (hasUnsavedWork(letter)) {
    patch(letter.id, { phase: 'closing' });
    if (!(await saveDraft())) {
      patch(letter.id, { phase: 'editing', closeFailed: true, minimised: false });
      return false;
    }
    toast.success(copy.compose.savedOnClose);
  } else {
    while (saving) await saving;
  }
  clearLetter(letter.id);
  return true;
}

// Someone else signed in: the letter goes, unsaved and unseen. At once, before
// the page is drawn for them.
useAdminStore.subscribe(({ admin }) => {
  const letter = current();
  if (letter && admin && ownerOf(admin) !== letter.owner) clearLetter(letter.id);
});

export function dropLetter() {
  const letter = current();
  if (letter) clearLetter(letter.id);
}

export async function discardLetter() {
  const letter = current();
  if (!letter || letter.phase !== 'editing') return;
  const token = mailToken();
  clearTimeout(autosaveTimer);
  patch(letter.id, { phase: 'discarding' });
  while (saving) await saving;
  const latest = current();
  if (latest?.id !== letter.id) return;
  const { draft } = latest;
  if (draft) {
    try {
      await deleteMail('drafts', draft.uidValidity, [draft.uid], token);
    } catch (err) {
      const code = mailErrorCode(err);
      if (code !== 'not_found' && code !== 'stale') {
        patch(letter.id, { phase: 'editing' });
        toast.error(copy.compose.discardFailed);
        return;
      }
    }
    toast.success(copy.compose.discarded);
    void sync();
  }
  clearLetter(letter.id);
}

// ---- Sending ------------------------------------------------------------------

function problemWith(letter: Letter): string | null {
  const { errors } = copy.compose;
  const everyone = [...letter.to, ...letter.cc, ...letter.bcc];
  if (!everyone.length) return errors.noRecipients;
  if (everyone.some((a) => !isEmail(a.email))) return errors.invalidRecipients;
  if (everyone.length > MAX_RECIPIENTS) return errors.tooManyRecipients;
  if ([...letter.subject].length > MAX_SUBJECT) return errors.subjectTooLong;
  if ([...letter.text].length > MAX_TEXT) return errors.textTooLong;
  if (letter.attachments.some((a) => a.missing)) return errors.missing;
  if (attachmentsSize(letter.attachments) > MAX_ATTACHMENTS_BYTES) {
    return fill(errors.tooLarge, { max: fileSize(MAX_ATTACHMENTS_BYTES) });
  }
  return null;
}

/** Commits half-typed recipients and checks the letter. False shows why. */
export function checkLetter(): boolean {
  for (const field of ['to', 'cc', 'bcc'] as const) commitRecipients(field);
  const letter = current();
  if (!letter) return false;
  const error = problemWith(letter);
  patch(letter.id, { error: error ?? standingWarning(letter) });
  return !error;
}

export async function sendLetter() {
  const letter = current();
  if (!letter || letter.phase !== 'editing' || !checkLetter()) return;
  const { id } = letter;
  const token = mailToken();
  clearTimeout(autosaveTimer);
  patch(id, { phase: 'sending', error: null, refused: [] });
  // A save in flight would leave an orphan draft behind.
  while (saving) await saving;

  try {
    await remapAttachments(id, token);
    const ready = current();
    if (ready?.id !== id) return;
    const missing = problemWith(ready);
    if (missing) {
      patch(id, { phase: 'editing', error: missing });
      return;
    }
    const { message, files } = outgoing(ready);
    const { savedToSent } = await sendMail(message, files, token);
    if (ready.replyTo) markAnswered(ready.replyTo);
    clearLetter(id);
    if (savedToSent) toast.success(copy.compose.sent);
    else toast.warning(copy.compose.sentNotSaved, { duration: 12_000 });
    void sync();
  } catch (err) {
    const code = mailErrorCode(err);
    let error: string = copy.errors[code];
    if (code === 'maybe_sent') {
      patch(id, { maybeSent: true });
      const failed = current();
      if (failed?.id === id && failed.draft) maybeSentDrafts.add(draftKey(failed.owner, failed.draft));
      // So that Göndərilənlər, where the warning points, is up to date.
      void sync();
    } else if (err instanceof MailApiError && err.recipients.length) {
      patch(id, { refused: err.recipients.map((r) => r.toLowerCase()) });
      error = fill(copy.compose.errors.refused, { emails: err.recipients.join(', ') });
    } else if (sourceGone(err)) {
      dropServerCopies(id);
      const { errors } = copy.compose;
      error = current()?.attachments.some((a) => a.missing) ? errors.missing : errors.sourceGone;
    }
    patch(id, { phase: 'editing', error });
    if (isDirty(letter)) scheduleAutosave();
  }
}

/** Header title of the letter: its subject, or what kind it is. */
export function letterTitle(letter: Letter): string {
  if (letter.subject.trim()) return letter.subject.trim();
  return letter.to.length ? displayName(letter.to[0]) : copy.compose[letter.mode];
}
