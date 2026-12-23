import { create } from 'zustand';
import { toast } from 'sonner';
import copy from '../data/mail.json';
import {
  deleteMail,
  fetchMailFolders,
  fetchMailMessage,
  fetchMailPage,
  mailErrorCode,
  moveMail,
  setMailFlags,
  type FlagPatch,
  type FolderSlug,
  type MailErrorCode,
  type MailFolder,
  type MailMessage,
  type MailPage,
  type MailSummary,
  type MessageRef,
} from '../lib/mailService';
import { isCurrentSession, mailToken } from './session';

/** Folders, the message list and the open message.
 *
 *  Three things run at once here: what the user loads (a folder, a search),
 *  the quiet checks for new mail (useNewMailCheck.ts), and optimistic changes
 *  (read, star, move). Two counters keep them apart: `listGen` drops answers
 *  for a list the user has left, and `changeEpoch` drops a quiet refresh that
 *  started before a change and would bring the old state back. A dropped
 *  refresh leaves its folder in `due`, so the next check repeats it. */

const PAGE_SIZE = 30;
/** A quiet check that hasn't finished by then never will. */
const CHECK_TIMEOUT_MS = 30_000;
/** Older than this, a running check isn't waited for (the device slept). */
const STALE_CHECK_MS = 10_000;

export interface OpenMessage extends MessageRef {
  status: 'loading' | 'ready' | 'error';
  message: MailMessage | null;
  error: MailErrorCode | null;
}

interface MailboxState {
  address: string;
  folders: MailFolder[] | null;
  foldersError: MailErrorCode | null;

  folder: FolderSlug;
  query: string;
  unreadOnly: boolean;

  status: 'loading' | 'ready' | 'error';
  error: MailErrorCode | null;
  uidValidity: number;
  total: number;
  messages: MailSummary[];
  nextBefore: number | null;
  loadingMore: boolean;
  moreFailed: boolean;
  selected: ReadonlySet<number>;

  /** The refresh button is spinning (a quiet refresh doesn't show). */
  refreshing: boolean;
  /** Set when a refresh of a list that is already showing failed. */
  syncError: MailErrorCode | null;
  lastSync: Date | null;
  /** The last arrival, for the screen-reader notice; `id` tells two apart. */
  newMail: { id: number; unread: number } | null;
  /** New, unread inbox letters that haven't been on screen yet. */
  arrived: readonly number[];

  open: OpenMessage | null;
}

const INITIAL: MailboxState = {
  address: '',
  folders: null,
  foldersError: null,
  folder: 'inbox',
  query: '',
  unreadOnly: false,
  status: 'loading',
  error: null,
  uidValidity: 0,
  total: 0,
  messages: [],
  nextBefore: null,
  loadingMore: false,
  moreFailed: false,
  selected: new Set(),
  refreshing: false,
  syncError: null,
  lastSync: null,
  newMail: null,
  arrived: [],
  open: null,
};

export const useMailbox = create<MailboxState>(() => INITIAL);
const get = useMailbox.getState;
const set = useMailbox.setState;

let listGen = 0;
let listAbort: AbortController | null = null;
let changeEpoch = 0;
let pendingChanges = 0;
let foldersRun = 0;
/** First pages are numbered as they are asked for, so that one held up on the
 *  way can't replace what a later one has already shown. */
let pageRun = 0;
let listShown = 0;
let inboxNoted = 0;
let quietFailures = 0;
let arrivals = 0;
let running: { level: CheckLevel; at: number; done: Promise<CheckOutcome> } | null = null;
/** Folders whose counts changed since their list was last read. */
const due = new Set<FolderSlug>();
/** The newest inbox letter seen so far: a higher uid is a later arrival. */
let inboxTop: { uidValidity: number; uid: number } | null = null;
/** Letters we moved to the inbox ourselves. They get a new uid there, so what
 *  they say is all there is to know them by. */
const movedByUs = new Set<string>();
let openAbort: AbortController | null = null;
const messageCache = new Map<string, MailMessage>();
const CACHE_LIMIT = 40;

const cacheKey = (ref: MessageRef) => `${ref.folder}/${ref.uidValidity}/${ref.uid}`;

/** Forget everything (sign-out, session over, another admin). */
export function resetMailbox() {
  listGen += 1;
  listAbort?.abort();
  openAbort?.abort();
  messageCache.clear();
  foldersRun += 1;
  quietFailures = 0;
  running = null;
  due.clear();
  inboxTop = null;
  movedByUs.clear();
  set(INITIAL, true);
}

function toastError(code: MailErrorCode) {
  if (code !== 'unauthorized') toast.error(copy.errors[code]);
}

// ---- Loading ----------------------------------------------------------------

/** How a check went. `dropped`: a change was being saved meanwhile, so the
 *  answer couldn't be used and is worth asking for again soon. */
export type CheckOutcome = 'ok' | 'dropped' | 'failed';

export async function loadFolders(signal?: AbortSignal): Promise<CheckOutcome> {
  const token = mailToken();
  const epoch = changeEpoch;
  const run = ++foldersRun;
  try {
    const result = await fetchMailFolders(token, signal);
    if (!isCurrentSession(token)) return 'ok';
    const before = get().folders;
    set({ address: result.address, foldersError: null, folders: before ?? result.folders });
    // Counts from before a change that is still being saved would jump back.
    if (run !== foldersRun || epoch !== changeEpoch || pendingChanges > 0) return 'dropped';
    for (const { slug, total, unread } of result.folders) {
      const old = before?.find((f) => f.slug === slug);
      // Our own changes are already in the old counts, so they don't differ.
      if (old && (old.total !== total || old.unread !== unread)) due.add(slug);
    }
    set({ folders: result.folders });
    return 'ok';
  } catch (err) {
    if (isCurrentSession(token) && run === foldersRun) {
      set({ foldersError: signal?.aborted ? 'mail_unavailable' : mailErrorCode(err) });
    }
    return 'failed';
  }
}

const letterKey = (m: MailSummary) => `${m.date}|${m.from?.email ?? ''}|${m.subject}`;

/** Compares the inbox's newest page with what was known and returns how many
 *  letters have arrived. Letters read elsewhere, or moved here by us, aren't
 *  new. */
function noteInbox(page: MailPage, unreadOnly: boolean, run: number): number {
  inboxNoted = run;
  const top = Math.max(0, ...page.messages.map((m) => m.uid));
  if (!inboxTop || inboxTop.uidValidity !== page.uidValidity) {
    // The unread ones alone don't tell where the inbox ends.
    if (!unreadOnly) inboxTop = { uidValidity: page.uidValidity, uid: top };
    set({ arrived: [] });
    return 0;
  }
  const last = inboxTop.uid;
  const fresh = page.messages.filter((m) => m.uid > last && !movedByUs.delete(letterKey(m)) && !m.seen).map((m) => m.uid);
  inboxTop = { ...inboxTop, uid: Math.max(last, top) };

  // Those read or moved elsewhere since are no longer waiting.
  const oldest = page.messages.at(-1)?.uid ?? 0;
  const unseen = new Set(page.messages.filter((m) => !m.seen).map((m) => m.uid));
  const arrived = get().arrived;
  const waiting = arrived.filter((uid) => unseen.has(uid) || (uid < oldest && page.nextBefore !== null));
  if (fresh.length || waiting.length !== arrived.length) set({ arrived: [...fresh, ...waiting] });
  return fresh.length;
}

/** The new letters have been on screen. */
export function clearArrived() {
  if (get().arrived.length) set({ arrived: [] });
}

function forgetArrived(folder: FolderSlug, uids: number[]) {
  if (folder !== 'inbox' || !get().arrived.some((uid) => uids.includes(uid))) return;
  set((s) => ({ arrived: s.arrived.filter((uid) => !uids.includes(uid)) }));
}

/** Looks at the inbox while another folder or a search is showing. */
async function checkInbox(token: string, signal?: AbortSignal): Promise<{ outcome: CheckOutcome; fresh: number }> {
  const epoch = changeEpoch;
  const run = ++pageRun;
  due.delete('inbox');
  try {
    const page = await fetchMailPage('inbox', { limit: PAGE_SIZE, signal }, token);
    if (!isCurrentSession(token) || run < inboxNoted) return { outcome: 'ok', fresh: 0 };
    if (epoch === changeEpoch && pendingChanges === 0) return { outcome: 'ok', fresh: noteInbox(page, false, run) };
  } catch (err) {
    if (run < inboxNoted) return { outcome: 'ok', fresh: 0 };
    due.add('inbox');
    throw err;
  }
  due.add('inbox');
  return { outcome: 'dropped', fresh: 0 };
}

/** Loads the first page of the current folder/search from scratch. */
export async function loadList() {
  const token = mailToken();
  const gen = ++listGen;
  const run = ++pageRun;
  listAbort?.abort();
  const abort = new AbortController();
  listAbort = abort;
  const { folder, query, unreadOnly } = get();
  set({
    status: 'loading', error: null, messages: [], total: 0, nextBefore: null,
    loadingMore: false, moreFailed: false, selected: new Set(), syncError: null,
  });
  if (!query) due.delete(folder);
  // So that a letter arriving while another folder is open can be told apart.
  if (!inboxTop && (folder !== 'inbox' || query || unreadOnly)) void checkInbox(token).catch(() => undefined);
  try {
    const page = await fetchMailPage(folder, { limit: PAGE_SIZE, query, unreadOnly, signal: abort.signal }, token);
    if (gen !== listGen) return;
    listShown = run;
    if (folder === 'inbox' && !query && run > inboxNoted) noteInbox(page, unreadOnly, run);
    set({ status: 'ready', ...page, lastSync: new Date() });
  } catch (err) {
    if (gen !== listGen) return;
    set({ status: 'error', error: mailErrorCode(err) });
  }
}

export async function loadMore() {
  const { folder, query, unreadOnly, nextBefore, loadingMore } = get();
  if (!nextBefore || loadingMore) return;
  const token = mailToken();
  const gen = listGen;
  set({ loadingMore: true, moreFailed: false });
  try {
    const page = await fetchMailPage(
      folder,
      { before: nextBefore, limit: PAGE_SIZE, query, unreadOnly, signal: listAbort?.signal },
      token,
    );
    if (gen !== listGen) return;
    if (get().nextBefore !== nextBefore) {
      // A refresh replaced the list meanwhile and it ends elsewhere now, so
      // this page could leave a gap. Go on from the new end.
      set({ loadingMore: false });
      return void loadMore();
    }
    if (page.uidValidity !== get().uidValidity) return void loadList();
    set((s) => {
      const known = new Set(s.messages.map((m) => m.uid));
      return {
        loadingMore: false,
        messages: [...s.messages, ...page.messages.filter((m) => !known.has(m.uid))],
        nextBefore: page.nextBefore,
      };
    });
  } catch {
    if (gen !== listGen) return;
    set({ loadingMore: false, moreFailed: true });
  }
}

/** Puts a fresh first page over the list, keeping the older pages the user
 *  has already loaded when the two still join up. */
async function refreshFirstPage(token: string, signal?: AbortSignal): Promise<{ outcome: CheckOutcome; fresh: number }> {
  const { folder, query, unreadOnly } = get();
  const gen = listGen;
  const epoch = changeEpoch;
  const run = ++pageRun;
  if (!query) due.delete(folder);
  let page: MailPage;
  try {
    page = await fetchMailPage(folder, { limit: PAGE_SIZE, query, unreadOnly, signal }, token);
  } catch (err) {
    if (gen !== listGen || run < listShown) return { outcome: 'ok', fresh: 0 };
    due.add(folder);
    throw err;
  }
  // The user has moved on and that list is being loaded anyway, or a refresh
  // that started later is already showing.
  if (gen !== listGen || run < listShown) return { outcome: 'ok', fresh: 0 };
  if (epoch !== changeEpoch || pendingChanges > 0) {
    due.add(folder);
    return { outcome: 'dropped', fresh: 0 };
  }
  listShown = run;
  const fresh = folder === 'inbox' && !query && run > inboxNoted ? noteInbox(page, unreadOnly, run) : 0;
  set((s) => {
    if (s.status !== 'ready' || page.uidValidity !== s.uidValidity) {
      return { ...page, status: 'ready', error: null, selected: new Set<number>() };
    }
    const oldest = page.messages.at(-1)?.uid;
    const joined = oldest !== undefined && page.nextBefore !== null && s.messages.some((m) => m.uid >= oldest);
    const older = joined ? s.messages.filter((m) => m.uid < oldest) : [];
    const messages = [...page.messages, ...older];
    const uids = new Set(messages.map((m) => m.uid));
    return {
      messages,
      total: page.total,
      nextBefore: older.length ? s.nextBefore : page.nextBefore,
      selected: new Set([...s.selected].filter((uid) => uids.has(uid))),
    };
  });
  return { outcome: 'ok', fresh };
}

/** 0: the counts, and the lists only where they changed. 1: the first page
 *  too. 2: the refresh button, which also repeats a search and restarts a list
 *  that is still loading. */
type CheckLevel = 0 | 1 | 2;

async function checkLists(level: CheckLevel, token: string, signal?: AbortSignal) {
  const { folder, query, status } = get();
  const jobs: Promise<{ outcome: CheckOutcome; fresh: number }>[] = [];
  if (level === 2 && status !== 'ready') {
    jobs.push(loadList().then(() => ({ outcome: 'ok', fresh: 0 })));
  } else if (status !== 'loading' && (level === 2 || (!query && (level === 1 || due.has(folder) || status === 'error')))) {
    // A search isn't repeated by itself: searching bodies is slow on IMAP.
    jobs.push(refreshFirstPage(token, signal));
  }
  if ((folder !== 'inbox' || query) && (level > 0 || !inboxTop || due.has('inbox'))) jobs.push(checkInbox(token, signal));

  const results = await Promise.allSettled(jobs);
  let outcome: CheckOutcome = 'ok';
  let error: MailErrorCode | null = null;
  let fresh = 0;
  for (const result of results) {
    if (result.status === 'rejected') {
      outcome = 'failed';
      error = signal?.aborted ? 'mail_unavailable' : mailErrorCode(result.reason);
    } else {
      fresh += result.value.fresh;
      if (result.value.outcome === 'dropped' && outcome === 'ok') outcome = 'dropped';
    }
  }
  return { outcome, error, fresh };
}

async function runCheck(level: CheckLevel): Promise<CheckOutcome> {
  const token = mailToken();
  const abort = new AbortController();
  const timer = level < 2 ? setTimeout(() => abort.abort(), CHECK_TIMEOUT_MS) : undefined;
  let folders: CheckOutcome;
  let lists: Awaited<ReturnType<typeof checkLists>>;
  if (level > 0) {
    [folders, lists] = await Promise.all([loadFolders(abort.signal), checkLists(level, token, abort.signal)]);
  } else {
    folders = await loadFolders(abort.signal);
    lists =
      folders === 'failed' || !isCurrentSession(token)
        ? { outcome: 'ok', error: null, fresh: 0 }
        : await checkLists(level, token, abort.signal);
  }
  clearTimeout(timer);
  if (!isCurrentSession(token)) return 'ok';

  if (lists.fresh > 0) {
    const unread = get().folders?.find((f) => f.slug === 'inbox')?.unread ?? 0;
    arrivals += 1;
    set({ newMail: { id: arrivals, unread: Math.max(unread, lists.fresh) } });
  }
  if (folders === 'failed' || lists.outcome === 'failed') {
    quietFailures += 1;
    // One quiet check may fail without a word; the next one is soon.
    if (level === 2 || quietFailures > 1) set({ syncError: lists.error ?? get().foldersError });
    return 'failed';
  }
  quietFailures = 0;
  set({ syncError: null, lastSync: new Date() });
  return folders === 'dropped' ? 'dropped' : lists.outcome;
}

/** Checks the mailbox. `manual` is the refresh button (with its spinner),
 *  `quick` the frequent look at the counts. Never throws. */
export async function sync({ manual = false, quick = false }: { manual?: boolean; quick?: boolean } = {}): Promise<CheckOutcome> {
  const level: CheckLevel = manual ? 2 : quick ? 0 : 1;
  if (manual) set({ refreshing: true });
  let mine = running;
  if (!mine || mine.level < level || Date.now() - mine.at > STALE_CHECK_MS) {
    mine = { level, at: Date.now(), done: runCheck(level) };
    running = mine;
  }
  const outcome = await mine.done;
  if (running === mine) running = null;
  if (manual) set({ refreshing: false });
  return outcome;
}

export function showFolder(folder: FolderSlug) {
  set({ folder, query: '', unreadOnly: false });
  void loadList();
}

export function setSearch(query: string) {
  if (query === get().query) return;
  set({ query });
  void loadList();
}

export function setUnreadOnly(unreadOnly: boolean) {
  set({ unreadOnly });
  void loadList();
}

// ---- The open message ---------------------------------------------------------

export async function openMessage(ref: MessageRef) {
  openAbort?.abort();
  const abort = new AbortController();
  openAbort = abort;
  const token = mailToken();
  const cached = messageCache.get(cacheKey(ref));
  set({ open: { ...ref, status: cached ? 'ready' : 'loading', message: cached ?? null, error: null } });
  try {
    const message = cached ?? (await fetchMailMessage(ref, token, abort.signal));
    if (abort.signal.aborted) return;
    if (!cached) {
      messageCache.set(cacheKey(ref), message);
      if (messageCache.size > CACHE_LIMIT) messageCache.delete(messageCache.keys().next().value!);
      set({ open: { ...ref, status: 'ready', message, error: null } });
    }
    if (!isSeen(ref, message)) void changeFlags(ref.folder, ref.uidValidity, [ref.uid], { seen: true });
  } catch (err) {
    if (abort.signal.aborted) return;
    set({ open: { ...ref, status: 'error', message: null, error: mailErrorCode(err) } });
  }
}

export function closeMessage() {
  openAbort?.abort();
  set({ open: null });
}

function inList(ref: MessageRef): MailSummary | undefined {
  const s = get();
  return s.folder === ref.folder && s.uidValidity === ref.uidValidity ? s.messages.find((m) => m.uid === ref.uid) : undefined;
}

function isSeen(ref: MessageRef, message: MailMessage): boolean {
  return (inList(ref) ?? message).seen;
}

// ---- Changes --------------------------------------------------------------------

/** Changes flags everywhere the message is held: list, open message, cache. */
function patchMessages(folder: FolderSlug, uidValidity: number, patchFor: (uid: number) => Partial<MailSummary> | undefined) {
  const s = get();
  const next: Partial<MailboxState> = {};
  if (s.folder === folder && s.uidValidity === uidValidity) {
    next.messages = s.messages.map((m) => {
      const patch = patchFor(m.uid);
      return patch ? { ...m, ...patch } : m;
    });
  }
  for (const [key, message] of messageCache) {
    if (!key.startsWith(`${folder}/${uidValidity}/`)) continue;
    const patch = patchFor(message.uid);
    if (patch) messageCache.set(key, { ...message, ...patch });
  }
  if (s.open?.message && s.open.folder === folder && s.open.uidValidity === uidValidity) {
    const patch = patchFor(s.open.uid);
    if (patch) next.open = { ...s.open, message: { ...s.open.message, ...patch } };
  }
  set(next);
}

function bumpFolder(slug: FolderSlug, unread: number, total: number) {
  set((s) => ({
    folders:
      s.folders?.map((f) =>
        f.slug === slug ? { ...f, unread: Math.max(0, f.unread + unread), total: Math.max(0, f.total + total) } : f,
      ) ?? null,
  }));
}

/** The current state of these messages, from the list or the open message. */
function known(folder: FolderSlug, uidValidity: number, uids: number[]): Map<number, MailSummary> {
  const found = new Map<number, MailSummary>();
  for (const uid of uids) {
    const ref = { folder, uidValidity, uid };
    const message = inList(ref) ?? messageCache.get(cacheKey(ref));
    if (message) found.set(uid, message);
  }
  return found;
}

function handleChangeError(err: unknown) {
  const code = mailErrorCode(err);
  toastError(code);
  if (code === 'stale') void loadList();
  if (code === 'stale' || code === 'not_found') void sync();
}

export async function changeFlags(folder: FolderSlug, uidValidity: number, uids: number[], patch: FlagPatch) {
  const token = mailToken();
  const before = known(folder, uidValidity, uids);
  const unreadDelta =
    patch.seen === undefined ? 0 : [...before.values()].filter((m) => m.seen !== patch.seen).length * (patch.seen ? -1 : 1);

  changeEpoch += 1;
  pendingChanges += 1;
  patchMessages(folder, uidValidity, (uid) => (uids.includes(uid) ? patch : undefined));
  bumpFolder(folder, unreadDelta, 0);
  if (patch.seen) forgetArrived(folder, uids);
  try {
    await setMailFlags(folder, uidValidity, uids, patch, token);
  } catch (err) {
    if (isCurrentSession(token)) {
      patchMessages(folder, uidValidity, (uid) => {
        const old = before.get(uid);
        if (!old) return undefined;
        return {
          ...(patch.seen !== undefined && { seen: old.seen }),
          ...(patch.flagged !== undefined && { flagged: old.flagged }),
        };
      });
      bumpFolder(folder, -unreadDelta, 0);
      handleChangeError(err);
    }
  } finally {
    pendingChanges -= 1;
    changeEpoch += 1;
  }
}

/** The original of a reply that went out. The server has set the flag. */
export function markAnswered(ref: MessageRef) {
  changeEpoch += 1;
  patchMessages(ref.folder, ref.uidValidity, (uid) => (uid === ref.uid ? { answered: true } : undefined));
}

function removeFromList(folder: FolderSlug, uidValidity: number, uids: number[]) {
  forgetArrived(folder, uids);
  set((s) =>
    s.folder === folder && s.uidValidity === uidValidity
      ? {
          messages: s.messages.filter((m) => !uids.includes(m.uid)),
          total: Math.max(0, s.total - uids.length),
          selected: new Set([...s.selected].filter((uid) => !uids.includes(uid))),
        }
      : {},
  );
}

/** The visible page may be used up while older messages remain. */
function refillIfEmpty() {
  const s = get();
  if (s.status === 'ready' && s.messages.length === 0 && s.nextBefore) void loadList();
}

export async function moveMessages(folder: FolderSlug, uidValidity: number, uids: number[], to: FolderSlug, doneText?: string) {
  const token = mailToken();
  const before = known(folder, uidValidity, uids);
  const unread = [...before.values()].filter((m) => !m.seen).length;
  const listed = uids.flatMap((uid) => inList({ folder, uidValidity, uid }) ?? []);

  changeEpoch += 1;
  pendingChanges += 1;
  removeFromList(folder, uidValidity, uids);
  bumpFolder(folder, -unread, -uids.length);
  bumpFolder(to, unread, uids.length);
  const keys = to === 'inbox' ? [...before.values()].map(letterKey) : [];
  for (const key of keys) movedByUs.add(key);
  let ok = false;
  try {
    await moveMail(folder, uidValidity, uids, to, token);
    ok = true;
  } catch (err) {
    for (const key of keys) movedByUs.delete(key);
    if (isCurrentSession(token)) {
      set((s) => {
        if (s.folder !== folder || s.uidValidity !== uidValidity) return {};
        const here = new Set(s.messages.map((m) => m.uid));
        const back = listed.filter((m) => !here.has(m.uid));
        return {
          messages: [...s.messages, ...back].sort((a, b) => b.uid - a.uid),
          total: s.total + uids.length,
        };
      });
      bumpFolder(folder, unread, uids.length);
      bumpFolder(to, -unread, -uids.length);
      handleChangeError(err);
    }
  } finally {
    pendingChanges -= 1;
    changeEpoch += 1;
  }
  if (ok && isCurrentSession(token)) {
    if (doneText) toast.success(doneText);
    refillIfEmpty();
    void loadFolders();
  }
  return ok;
}

/** Permanent, so it isn't optimistic: the rows leave once the server says so. */
export async function deleteMessages(folder: FolderSlug, uidValidity: number, uids: number[]): Promise<boolean> {
  const token = mailToken();
  try {
    await deleteMail(folder, uidValidity, uids, token);
  } catch (err) {
    if (isCurrentSession(token)) handleChangeError(err);
    return false;
  }
  changeEpoch += 1;
  removeFromList(folder, uidValidity, uids);
  refillIfEmpty();
  void loadFolders();
  return true;
}

/** Restoring from the trash: our own letters go back to Sent, the rest to the
 *  inbox (IMAP doesn't remember where a message came from). */
export async function restoreMessages(uidValidity: number, uids: number[]) {
  const { address } = get();
  const own = [...known('trash', uidValidity, uids).values()]
    .filter((m) => m.from && m.from.email.toLowerCase() === address.toLowerCase())
    .map((m) => m.uid);
  const others = uids.filter((uid) => !own.includes(uid));
  if (own.length && others.length) {
    const results = await Promise.all([
      moveMessages('trash', uidValidity, own, 'sent'),
      moveMessages('trash', uidValidity, others, 'inbox'),
    ]);
    if (results.every(Boolean)) toast.success(copy.done.restored);
  } else {
    const to = own.length ? 'sent' : 'inbox';
    await moveMessages('trash', uidValidity, uids, to, copy.done[to]);
  }
}

// ---- Selection --------------------------------------------------------------------

export function toggleSelected(uid: number) {
  set((s) => {
    const selected = new Set(s.selected);
    if (!selected.delete(uid)) selected.add(uid);
    return { selected };
  });
}

export function selectAll(on: boolean) {
  set((s) => ({ selected: on ? new Set(s.messages.map((m) => m.uid)) : new Set() }));
}
