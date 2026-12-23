/**
 * MAIL SERVICE — the shared info@simart.az inbox (email.simart.az)
 * ----------------------------------------------------------------
 * Every call needs an admin's bearer token. The backend talks to the mailbox
 * over IMAP/SMTP; no mailbox credentials ever reach the browser.
 *
 * Failures are thrown as `MailApiError` with a stable `code`; the page maps
 * the code to its own text (data/mail.json) and never shows the server's.
 * Only `unauthorized` (401) means the admin session is over: mailbox login
 * problems arrive as 502 `mail_auth_failed`.
 */
import { OfflineError, fetchOrOffline, isOffline } from './net';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export const FOLDER_SLUGS = ['inbox', 'sent', 'drafts', 'spam', 'trash'] as const;
export type FolderSlug = (typeof FOLDER_SLUGS)[number];

const ERROR_CODES = [
  'unauthorized', 'forbidden', 'not_configured', 'mail_auth_failed', 'mail_unavailable', 'send_failed',
  'maybe_sent', 'recipient_refused', 'signatures_unavailable',
  'not_found', 'stale', 'invalid', 'too_large', 'rate_limited', 'offline', 'unknown',
] as const;
export type MailErrorCode = (typeof ERROR_CODES)[number];

export class MailApiError extends Error {
  readonly code: MailErrorCode;
  /** `recipient_refused`: the addresses the mail server turned down. */
  readonly recipients: string[];
  /** A server error that didn't come from the mail service itself (the gateway,
   *  a crash), so nothing is known about how far the request got. */
  readonly unexplained: boolean;
  constructor(code: MailErrorCode, recipients: string[] = [], unexplained = false) {
    super(code);
    this.name = 'MailApiError';
    this.code = code;
    this.recipients = recipients;
    this.unexplained = unexplained;
  }
}

export interface MailAddress {
  name: string;
  email: string;
}

export interface MailFolder {
  slug: FolderSlug;
  total: number;
  unread: number;
}

export interface MailFolders {
  address: string;
  fromName: string;
  folders: MailFolder[];
}

export interface MailSummary {
  uid: number;
  from: MailAddress | null;
  to: MailAddress[];
  subject: string;
  date: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
}

export interface MailPage {
  uidValidity: number;
  total: number;
  messages: MailSummary[];
  nextBefore: number | null;
}

export interface MailAttachment {
  index: number;
  filename: string;
  contentType: string;
  size: number;
}

export interface MailMessage extends MailSummary {
  uidValidity: number;
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  messageId: string;
  inReplyTo: string;
  references: string[];
  text: string;
  /** Sanitised on the server; remote images sit in `data-remote-src`. */
  html: string | null;
  hasRemoteImages: boolean;
  attachments: MailAttachment[];
  /** Drafts only: the message this draft answers. */
  replyTarget?: MessageRef | null;
}

export type SignatureKind = 'personal' | 'shared';
export type SignatureChoice = SignatureKind | 'none';

/** `personal`, `default` and `useInReplies` belong to the signed-in admin;
 *  `shared` is the same for everyone. Plain text; '' means there is none. */
export interface MailSignatures {
  personal: string;
  shared: string;
  default: SignatureChoice;
  useInReplies: boolean;
}

export interface MessageRef {
  folder: FolderSlug;
  uid: number;
  uidValidity: number;
}

export interface DraftRef {
  uid: number;
  uidValidity: number;
}

export interface OutgoingMail {
  /** "a@b.az" or "Name <a@b.az>"; see `mailboxString`. */
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string[];
  /** Marks the original as answered once the letter is sent. A saved draft
   *  remembers it (`replyTarget`). */
  replyTo?: MessageRef;
  /** Removed after sending; replaced when saving a draft. */
  draft?: DraftRef;
  forwardAttachments?: MessageRef & { indexes: number[] };
}

/** Codes the server can give. The rest are the page's own. */
function isServerCode(code: unknown): code is MailErrorCode {
  return code !== 'unauthorized' && code !== 'offline' && code !== 'unknown' && (ERROR_CODES as readonly unknown[]).includes(code);
}

function codeFor(status: number, code: unknown): MailErrorCode {
  // Only a real 401 may end the session, whatever the body says.
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (isServerCode(code)) return code;
  if (status === 404) return 'not_found';
  if (status === 409) return 'stale';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status === 400) return 'invalid';
  // A gateway error page (the backend is waking up or restarting).
  if (status === 502 || status === 503 || status === 504) return 'mail_unavailable';
  return 'unknown';
}

/** The code of anything a mail call can throw. */
export function mailErrorCode(err: unknown): MailErrorCode {
  if (err instanceof MailApiError) return err.code;
  return isOffline(err) ? 'offline' : 'unknown';
}

type UnauthorizedHandler = (token: string) => Promise<string | null>;
let handleUnauthorized: UnauthorizedHandler = async () => null;

/** What to do about a 401 (session.ts). It gives a newer token to repeat the
 *  call with, or null. A refused call has done nothing, so repeating is safe. */
export function onUnauthorized(handler: UnauthorizedHandler) {
  handleUnauthorized = handler;
}

async function request(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  return requestOnce(path, token, init).catch(async (err: unknown) => {
    if (mailErrorCode(err) !== 'unauthorized') throw err;
    const newer = await handleUnauthorized(token);
    if (!newer) throw err;
    return requestOnce(path, newer, init).catch(async (again: unknown) => {
      if (mailErrorCode(again) === 'unauthorized') await handleUnauthorized(newer);
      throw again;
    });
  });
}

async function requestOnce(path: string, token: string, init: RequestInit): Promise<Response> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const response = await fetchOrOffline(new URL(path, API_BASE_URL), {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { code?: unknown; recipients?: unknown } | null;
    const recipients = Array.isArray(problem?.recipients) ? problem.recipients.filter((r) => typeof r === 'string') : [];
    throw new MailApiError(
      codeFor(response.status, problem?.code),
      recipients,
      response.status >= 500 && !isServerCode(problem?.code),
    );
  }
  return response;
}

function sendJson(method: 'POST' | 'PUT', path: string, token: string, body: unknown): Promise<Response> {
  return request(path, token, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const postJson = (path: string, token: string, body: unknown) => sendJson('POST', path, token, body);

const messagesPath = (folder: FolderSlug) => `/api/mail/folders/${folder}/messages`;

export async function fetchMailFolders(token: string, signal?: AbortSignal): Promise<MailFolders> {
  return (await request('/api/mail/folders', token, { signal })).json();
}

export async function fetchMailPage(
  folder: FolderSlug,
  options: { before?: number; limit?: number; query?: string; unreadOnly?: boolean; signal?: AbortSignal },
  token: string,
): Promise<MailPage> {
  const params = new URLSearchParams();
  if (options.before) params.set('before', String(options.before));
  if (options.limit) params.set('limit', String(options.limit));
  if (options.query) params.set('q', options.query);
  if (options.unreadOnly) params.set('unread', '1');
  const qs = params.toString();
  return (await request(`${messagesPath(folder)}${qs ? `?${qs}` : ''}`, token, { signal: options.signal })).json();
}

/** Reading a message doesn't mark it as read; see `setMailFlags`. */
export async function fetchMailMessage(ref: MessageRef, token: string, signal?: AbortSignal): Promise<MailMessage> {
  return (await request(`${messagesPath(ref.folder)}/${ref.uid}?uidValidity=${ref.uidValidity}`, token, { signal })).json();
}

export async function fetchMailAttachment(ref: MessageRef, index: number, token: string): Promise<Blob> {
  const path = `${messagesPath(ref.folder)}/${ref.uid}/attachments/${index}?uidValidity=${ref.uidValidity}`;
  return (await request(path, token)).blob();
}

/** The server takes at most 100 uids per call. */
async function inChunks(uids: number[], run: (chunk: number[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < uids.length; i += 100) await run(uids.slice(i, i + 100));
}

export interface FlagPatch {
  seen?: boolean;
  flagged?: boolean;
}

export function setMailFlags(folder: FolderSlug, uidValidity: number, uids: number[], patch: FlagPatch, token: string) {
  return inChunks(uids, (chunk) => postJson(`${messagesPath(folder)}/flags`, token, { uidValidity, uids: chunk, ...patch }));
}

export function moveMail(folder: FolderSlug, uidValidity: number, uids: number[], to: FolderSlug, token: string) {
  return inChunks(uids, (chunk) => postJson(`${messagesPath(folder)}/move`, token, { uidValidity, uids: chunk, to }));
}

/** Permanent. The server allows it in trash, spam and drafts only. */
export function deleteMail(folder: FolderSlug, uidValidity: number, uids: number[], token: string) {
  return inChunks(uids, (chunk) => postJson(`${messagesPath(folder)}/delete`, token, { uidValidity, uids: chunk }));
}

function toForm(message: OutgoingMail, files: File[]): FormData {
  const form = new FormData();
  form.set('message', JSON.stringify(message));
  for (const file of files) form.append('attachments', file, file.name);
  return form;
}

/** `savedToSent: false` still means the mail went out.
 *
 *  Throws `maybe_sent` whenever the answer was lost or doesn't come from the
 *  mail service: the letter may be out by then, and "try again" would send it
 *  twice. */
export async function sendMail(message: OutgoingMail, files: File[], token: string): Promise<{ savedToSent: boolean }> {
  // Known before anything leaves the device, so this one is certain.
  if (navigator.onLine === false) throw new OfflineError();
  try {
    return await (await request('/api/mail/send', token, { method: 'POST', body: toForm(message, files) })).json();
  } catch (err) {
    if (err instanceof MailApiError && !err.unexplained) throw err;
    throw new MailApiError('maybe_sent');
  }
}

export async function saveMailDraft(message: OutgoingMail, files: File[], token: string): Promise<DraftRef> {
  return (await request('/api/mail/drafts', token, { method: 'POST', body: toForm(message, files) })).json();
}

/** These don't touch the mailbox, so they work while it is down, and the
 *  other way round. Each save answers with the whole of it. */
export async function fetchSignatures(token: string): Promise<MailSignatures> {
  return (await request('/api/mail/signatures', token)).json();
}

export async function saveSignature(kind: SignatureKind, text: string, token: string): Promise<MailSignatures> {
  return (await sendJson('PUT', `/api/mail/signatures/${kind}`, token, { text })).json();
}

export async function saveSignatureSettings(
  settings: Pick<MailSignatures, 'default' | 'useInReplies'>,
  token: string,
): Promise<MailSignatures> {
  return (await sendJson('PUT', '/api/mail/signatures/settings', token, settings)).json();
}
