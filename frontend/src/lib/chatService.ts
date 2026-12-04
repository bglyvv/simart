/**
 * CHAT SERVICE — teacher messaging (backend/internal/chat)
 * --------------------------------------------------------
 * One-to-one chats between a teacher and a student, and groups the teacher
 * creates from students in their classes. The teacher uses their own token;
 * a child uses the family token plus their childId (`Viewer`).
 *
 * Live updates: `useChatInbox` keeps one long-poll per viewer open
 * (`GET .../sync?after=<version>`, answers as soon as something the viewer
 * can see changes) and reloads the conversation list each time. Every
 * component using the same viewer shares that one loop (the sidebar badge and
 * the messages page don't open two).
 */
import { useCallback, useSyncExternalStore } from 'react';
import { fetchOrOffline, isOffline } from './net';
import { waitOrOnline } from './useOnline';
import { MONTHS_AZ } from './dob';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export type Viewer = { kind: 'teacher'; token: string; id: string } | { kind: 'child'; token: string; id: string };

export interface ChatMember {
  childId: string;
  name: string;
  avatarEmoji: string;
  lastReadSeq: number;
}

export interface ChatMessage {
  id: string;
  seq: number;
  conversationId: string;
  senderType: 'teacher' | 'child';
  senderId: string;
  senderName: string;
  senderAvatar: string;
  /** Empty when the teacher removed the message. */
  body: string;
  createdAt: string;
  deleted: boolean;
}

export interface Conversation {
  id: string;
  kind: 'direct' | 'group';
  /** The group's name, or the other person's name in a direct chat. */
  title: string;
  teacherId: string;
  teacherName: string;
  /** Group setting: students read but can't write. */
  teacherOnly: boolean;
  teacherLastReadSeq: number;
  members: ChatMember[];
  lastMessage: ChatMessage | null;
  unread: number;
  canWrite: boolean;
  createdAt: string;
}

export interface ChatStudent {
  childId: string;
  name: string;
  avatarEmoji: string;
  classNames: string[];
}

export interface ChatClass {
  id: string;
  name: string;
  childIds: string[];
}

export interface ChatTeacher {
  teacherId: string;
  name: string;
  classNames: string[];
}

export interface GroupInput {
  title: string;
  teacherOnly: boolean;
  childIds: string[];
}

export const MAX_MESSAGE_LENGTH = 2000;

function basePath(v: Viewer): string {
  return v.kind === 'teacher' ? '/api/chat/teacher' : `/api/chat/children/${v.id}`;
}

async function request<T>(v: Viewer, path: string, init?: RequestInit): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const response = await fetchOrOffline(new URL(basePath(v) + path, API_BASE_URL), {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${v.token}` },
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    const err = new Error(problem?.error ?? 'Əlaqə alınmadı.') as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const listConversations = (v: Viewer) => request<Conversation[]>(v, '/conversations');
export const getConversation = (v: Viewer, id: string) => request<Conversation>(v, `/conversations/${id}`);
export const listMessages = (v: Viewer, id: string, before?: number) =>
  request<{ messages: ChatMessage[]; hasMore: boolean }>(v, `/conversations/${id}/messages${before ? `?before=${before}` : ''}`);
export const sendMessage = (v: Viewer, id: string, body: string) =>
  request<ChatMessage>(v, `/conversations/${id}/messages`, post({ body }));
export const markRead = (v: Viewer, id: string, seq: number) => request<void>(v, `/conversations/${id}/read`, post({ seq }));
/** Teacher: pass the student's id; child: the teacher's. */
export const openDirect = (v: Viewer, otherId: string) =>
  request<Conversation>(v, '/direct', post(v.kind === 'teacher' ? { childId: otherId } : { teacherId: otherId }));

// teacher only
export const teacherStudents = (v: Viewer) => request<{ classes: ChatClass[]; students: ChatStudent[] }>(v, '/students');
export const createGroup = (v: Viewer, input: GroupInput) => request<Conversation>(v, '/groups', post(input));
export const updateGroup = (v: Viewer, id: string, input: GroupInput) =>
  request<Conversation>(v, `/groups/${id}`, { method: 'PUT', body: JSON.stringify(input) });
export const deleteGroup = (v: Viewer, id: string) => request<void>(v, `/groups/${id}`, { method: 'DELETE' });
export const deleteMessage = (v: Viewer, messageId: string) => request<void>(v, `/messages/${messageId}`, { method: 'DELETE' });

// child only
export const childTeachers = (v: Viewer) => request<ChatTeacher[]>(v, '/teachers');

// ------------------------------------------------------------ live inbox

export interface InboxState {
  conversations: Conversation[] | null;
  /** Changes whenever anything the viewer can see changed. */
  version: number;
  connected: boolean;
  error: string;
}

const EMPTY: InboxState = { conversations: null, version: 0, connected: true, error: '' };

/** One long-poll loop per viewer, started by the first subscriber and
 *  stopped when the last one leaves. */
class Inbox {
  state: InboxState = EMPTY;
  viewer: Viewer;
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private reloadAsked = false;

  constructor(viewer: Viewer) {
    this.viewer = viewer;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  };

  private set(patch: Partial<InboxState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Reload the list now (after the viewer's own change). */
  refresh = () => {
    this.reloadAsked = true;
    listConversations(this.viewer)
      .then((conversations) => this.set({ conversations, error: '' }))
      .catch(() => {});
  };

  private start() {
    const controller = new AbortController();
    this.controller = controller;
    (async () => {
      let after = -1;
      while (!controller.signal.aborted) {
        try {
          const { version } = await request<{ version: number }>(this.viewer, `/sync?after=${after}`, {
            signal: controller.signal,
          });
          if (version !== after || this.reloadAsked) {
            this.reloadAsked = false;
            const conversations = await listConversations(this.viewer);
            if (controller.signal.aborted) return;
            this.set({ conversations, version, connected: true, error: '' });
          } else if (!this.state.connected) {
            this.set({ connected: true });
          }
          after = version;
        } catch (err) {
          if (controller.signal.aborted) return;
          const status = (err as { status?: number }).status;
          if (status === 401 || status === 403 || status === 404) {
            this.set({ error: (err as Error).message, connected: true });
            return;
          }
          if (isOffline(err)) this.set({ connected: false });
          await waitOrOnline(2000, controller.signal);
        }
      }
    })();
  }

  private stop() {
    this.controller?.abort();
    this.controller = null;
  }
}

const inboxes = new Map<string, Inbox>();
const noop = () => () => {};

/** The viewer's conversations, kept live. Pass null to stay idle. */
export function useChatInbox(viewer: Viewer | null): InboxState & { refresh: () => void } {
  const key = viewer ? `${viewer.kind}:${viewer.id}:${viewer.token}` : '';
  let inbox: Inbox | undefined;
  if (viewer) {
    inbox = inboxes.get(key);
    if (!inbox) {
      inbox = new Inbox(viewer);
      inboxes.set(key, inbox);
    }
  }
  const state = useSyncExternalStore(
    inbox ? inbox.subscribe : noop,
    () => (inbox ? inbox.state : EMPTY),
  );
  const refresh = useCallback(() => inbox?.refresh(), [inbox]);
  return { ...state, refresh };
}

/** Total unread messages (for nav badges). */
export function unreadTotal(conversations: Conversation[] | null): number {
  return (conversations ?? []).reduce((n, c) => n + c.unread, 0);
}

// ------------------------------------------------------------ formatting

const pad = (n: number) => String(n).padStart(2, '0');

/** "14:05" */
export function formatClock(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "Bu gün", "Dünən", "3 dekabr" (with the year when it isn't this year). */
export function formatDay(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(d, today)) return 'Bu gün';
  if (sameDay(d, yesterday)) return 'Dünən';
  const label = `${d.getDate()} ${MONTHS_AZ[d.getMonth()].toLocaleLowerCase('az')}`;
  return d.getFullYear() === today.getFullYear() ? label : `${label} ${d.getFullYear()}`;
}

/** The list's time column: the clock today, "Dünən", or the date. */
export function formatListTime(iso: string): string {
  const day = formatDay(iso);
  return day === 'Bu gün' ? formatClock(iso) : day;
}

export function isSameDay(a: string, b: string): boolean {
  return sameDay(new Date(a), new Date(b));
}
