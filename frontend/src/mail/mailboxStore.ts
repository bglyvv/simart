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
  type MailSummary,
  type MessageRef,
} from '../lib/mailService';
import { isCurrentSession, mailToken } from './session';

/** Folders, the message list and the open message.
 *
 *  Three things run at once here: what the user loads (a folder, a search),
 *  the quiet 60 s refresh, and optimistic changes (read, star, move). Two
 *  counters keep them apart: `listGen` drops answers for a list the user has
 *  left, and `changeEpoch` drops a quiet refresh that started before a change
 *  and would bring the old state back. */

const PAGE_SIZE = 30;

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
  /** Unread count at the last arrival, for the screen-reader notice. */
  newMail: number | null;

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
  open: null,
};

export const useMailbox = create<MailboxState>(() => INITIAL);
const get = useMailbox.getState;
const set = useMailbox.setState;

let listGen = 0;
let listAbort: AbortController | null = null;
let changeEpoch = 0;
let pendingChanges = 0;
let syncing: Promise<void> | null = null;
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
  set(INITIAL, true);
}

function toastError(code: MailErrorCode) {
  if (code !== 'unauthorized') toast.error(copy.errors[code]);
}

// ---- Loading ----------------------------------------------------------------

export async function loadFolders() {
  const token = mailToken();
  const epoch = changeEpoch;
  try {
    const result = await fetchMailFolders(token);
    if (!isCurrentSession(token)) return;
    // Counts from before a change that is still being saved would jump back.
    if (epoch === changeEpoch && pendingChanges === 0) {
      const unread = (folders: MailFolder[] | null) => folders?.find((f) => f.slug === 'inbox')?.unread;
      const before = unread(get().folders);
      const now = unread(result.folders);
      if (before !== undefined && now !== undefined && now > before) set({ newMail: now });
      set({ folders: result.folders });
    }
    set({ address: result.address, foldersError: null, folders: get().folders ?? result.folders });
  } catch (err) {
    if (isCurrentSession(token)) set({ foldersError: mailErrorCode(err) });
  }
}

/** Loads the first page of the current folder/search from scratch. */
export async function loadList() {
  const token = mailToken();
  const gen = ++listGen;
  listAbort?.abort();
  const abort = new AbortController();
  listAbort = abort;
  const { folder, query, unreadOnly } = get();
  set({
    status: 'loading', error: null, messages: [], total: 0, nextBefore: null,
    loadingMore: false, moreFailed: false, selected: new Set(), syncError: null,
  });
  try {
    const page = await fetchMailPage(folder, { limit: PAGE_SIZE, query, unreadOnly, signal: abort.signal }, token);
    if (gen !== listGen) return;
    set({ status: 'ready', ...page, lastSync: new Date() });
  } catch (err) {
    if (gen !== listGen) return;
    set({ status: 'error', error: mailErrorCode(err) });
  }
}

export async function loadMore() {
  const { folder, query, unreadOnly, nextBefore, loadingMore, uidValidity } = get();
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
    if (page.uidValidity !== uidValidity) return void loadList();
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
async function refreshFirstPage(token: string) {
  const { folder, query, unreadOnly, status } = get();
  if (status !== 'ready') return loadList();
  const gen = listGen;
  const epoch = changeEpoch;
  const page = await fetchMailPage(folder, { limit: PAGE_SIZE, query, unreadOnly, signal: listAbort?.signal }, token);
  if (gen !== listGen || epoch !== changeEpoch || pendingChanges > 0) return;
  set((s) => {
    if (page.uidValidity !== s.uidValidity) return { ...page, selected: new Set<number>() };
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
}

/** Folder counts plus the newest page. `manual` shows the spinner. A search
 *  isn't repeated by the timer, because searching bodies is slow on IMAP. */
export async function sync({ manual = false }: { manual?: boolean } = {}) {
  if (manual) set({ refreshing: true });
  if (!syncing) {
    syncing = (async () => {
      const token = mailToken();
      const list = manual || !get().query ? refreshFirstPage(token) : Promise.resolve();
      const [, listResult] = await Promise.allSettled([loadFolders(), list]);
      if (!isCurrentSession(token)) return;
      if (listResult.status === 'rejected') {
        if (listAbort?.signal.aborted) return;
        set({ syncError: mailErrorCode(listResult.reason) });
      } else if (get().foldersError) {
        set({ syncError: get().foldersError });
      } else {
        set({ syncError: null, lastSync: new Date() });
      }
    })().finally(() => {
      syncing = null;
    });
  }
  await syncing;
  if (manual) set({ refreshing: false });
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
  let ok = false;
  try {
    await moveMail(folder, uidValidity, uids, to, token);
    ok = true;
  } catch (err) {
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
