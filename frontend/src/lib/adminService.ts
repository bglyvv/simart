/**
 * ADMIN SERVICE — backed by the real SimartBackend.Api
 * -------------------------------------------------------
 * `POST /api/admin/login` and `GET /api/admin/families` (see backend/README.md
 * — "Admin auth"). The account directory and every admin-only write
 * (content sync, habit catalog writes) now require the bearer token login
 * returns — the backend rejects a request with no token, or a family
 * parent's token, with 401/403 the same way the family-ownership checks do.
 * There's deliberately no `signUpAdmin` here — unlike Parent, admin accounts
 * have no public signup; see Program.cs's startup-seeding comment on the
 * backend for why.
 */
import { ADMIN_SESSION_ENDED, sessionFetch, sessionFetchOrOffline } from './adminSession';
import type { ContactMessage } from './contactService';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface AdminLoginInput {
  email: string;
  password: string;
}

export interface AdminAccount {
  adminId: string;
  fullName: string;
  email: string;
  /** Send as `Authorization: Bearer {token}` on every other admin-only call. */
  token: string;
}

/** Throws a TypeError when the server can't be reached, else AdminApiError. */
export async function loginAdmin(input: AdminLoginInput): Promise<AdminAccount> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL('/api/admin/login', API_BASE_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    // Both login pages know wrong credentials by this English text; every
    // other failure carries Azerbaijani text that can be shown as is.
    if (response.status === 401) throw new AdminApiError('Incorrect email or password.', 401);
    throw new AdminApiError(
      response.status === 429 ? ADMIN_ERROR_BY_STATUS[429] : 'Daxil olmaq mümkün olmadı. Bir az sonra yenidən cəhd edin.',
      response.status,
    );
  }

  return (await response.json()) as AdminAccount;
}

export interface FamilyParentSummary {
  parentId: string;
  fullName: string;
  email: string;
}

export interface FamilyChildSummary {
  childId: string;
  name: string;
  gender: string;
  dateOfBirth: string;
  city: string;
  /** The child's school name, or null for none. */
  school?: string | null;
}

export interface FamilySummary {
  familyId: string;
  createdAt: string;
  parents: FamilyParentSummary[];
  children: FamilyChildSummary[];
  /** Set only on a row returned by fetchDeactivatedFamilies — null on the
   * active directory. */
  deactivatedAt: string | null;
}

async function requestJson<TResult>(path: string, init?: RequestInit): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await sessionFetch(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as TResult;
}

async function requestVoid(path: string, init?: RequestInit): Promise<void> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await sessionFetch(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`);
  }
}

export function fetchFamilies(token: string): Promise<FamilySummary[]> {
  return requestJson<FamilySummary[]>('/api/admin/families', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** GET /api/admin/families/deactivated — backs AdminAccountsPage.tsx's
 * "Deaktiv edilmiş" tab. */
export function fetchDeactivatedFamilies(token: string): Promise<FamilySummary[]> {
  return requestJson<FamilySummary[]>('/api/admin/families/deactivated', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Cascades onto every parent/child under the family (see backend/README.md,
 * "Admin account management") — soft-delete, undone by reactivateFamily. */
export function deactivateFamily(familyId: string, token: string): Promise<void> {
  return requestVoid(`/api/admin/families/${familyId}/deactivate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function reactivateFamily(familyId: string, token: string): Promise<void> {
  return requestVoid(`/api/admin/families/${familyId}/reactivate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Admin edit — a parent's display name only, never email or password. */
export function updateParent(parentId: string, fullName: string, token: string): Promise<void> {
  return requestVoid(`/api/admin/parents/${parentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ fullName }),
  });
}

/** Admin edit — a child's name, city and school. `school`: undefined leaves
 *  it alone, null clears it. */
export function updateChild(
  childId: string,
  name: string,
  city: string,
  token: string,
  school?: string | null,
): Promise<void> {
  return requestVoid(`/api/admin/children/${childId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(school === undefined ? { name, city } : { name, city, school }),
  });
}

/**
 * Reward proposals — "partner can create something that can be redeemed
 * using XP, admin should accept it; admin can also edit it, which sends it
 * back to the partner's panel; once they approve it, it's public." See
 * backend/README.md's "Reward proposals". `Events` is the full history —
 * always included, oldest first.
 */
export interface RewardProposalEvent {
  eventType: 'submitted' | 'edited_by_admin' | 'accepted_by_admin' | 'declined_by_admin' | 'approved_by_partner' | 'rejected_by_partner' | 'published';
  actorType: 'partner' | 'admin';
  note: string | null;
  occurredAt: string;
}

export interface RewardProposal {
  id: string;
  partnerId: string;
  partnerName: string;
  title: string;
  description: string | null;
  costXp: number;
  icon: string;
  status: 'pending_admin_review' | 'admin_edited_pending_partner' | 'rejected_by_partner' | 'approved' | 'declined_by_admin';
  publishedRewardId: string | null;
  createdAt: string;
  updatedAt: string;
  events: RewardProposalEvent[];
}

/** GET /api/admin/reward-proposals[?status=] — the admin review queue,
 * every partner's proposals, newest first. */
export function fetchAdminRewardProposals(token: string, status?: string): Promise<RewardProposal[]> {
  const url = status ? `/api/admin/reward-proposals?status=${status}` : '/api/admin/reward-proposals';
  return requestJson<RewardProposal[]>(url, { headers: { Authorization: `Bearer ${token}` } });
}

/** Accepts a proposal's terms exactly as submitted — publishes immediately. */
export function acceptRewardProposal(proposalId: string, token: string): Promise<RewardProposal> {
  return requestJson<RewardProposal>(`/api/admin/reward-proposals/${proposalId}/accept`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Changes the proposed terms — sends it to the partner's own panel for
 * them to approve or reject the new terms before it can go public. */
export function editRewardProposal(
  proposalId: string,
  input: { title: string; description?: string; costXp: number; icon: string },
  token: string,
): Promise<RewardProposal> {
  return requestJson<RewardProposal>(`/api/admin/reward-proposals/${proposalId}/edit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
}

/** Turns a proposal down outright — terminal, unlike a partner rejecting an edit. */
export function declineRewardProposal(proposalId: string, note: string | undefined, token: string): Promise<RewardProposal> {
  return requestJson<RewardProposal>(`/api/admin/reward-proposals/${proposalId}/decline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ note }),
  });
}

/**
 * Admin accounts (/admin/admins). Every admin is a full admin and only an
 * admin can add another; see backend/README.md. A deactivated admin's tokens,
 * and tokens from before a password change or reset, get 401 at once.
 */
export interface ManagedAdmin {
  id: string;
  fullName: string;
  email: string;
  active: boolean;
  /** The admin this token belongs to. */
  isSelf: boolean;
  /** The main admin from the server's settings: its password can't be changed
   *  here. Missing from an older backend, which means false. */
  isSeed?: boolean;
  createdAt: string | null;
}

/** A failed admin-accounts call. The message is always our own Azerbaijani
 *  text, chosen by `code` first and then by `status`. */
export class AdminApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
    this.code = code;
  }
}

const ADMIN_ERROR_BY_CODE: Record<string, string> = {
  invalid: 'Məlumatlar düzgün deyil. Adı, e-poçtu və şifrəni yoxlayın.',
  email_taken: 'Bu e-poçt ilə admin hesabı artıq var. «Deaktiv edilmiş» bölməsinə də baxın.',
  cannot_deactivate_self: 'Öz hesabınızı deaktiv edə bilməzsiniz.',
  last_admin: 'Bu, sonuncu aktiv admindir. Əvvəlcə başqa admin əlavə edin.',
  use_change_password: 'Öz şifrəniz üçün «Şifrəni dəyiş» düyməsindən istifadə edin.',
  seed_admin_password: 'Əsas adminin şifrəsi buradan dəyişdirilə bilməz.',
  wrong_password: 'Cari şifrə yanlışdır.',
};

const ADMIN_ERROR_BY_STATUS: Record<number, string> = {
  400: ADMIN_ERROR_BY_CODE.invalid,
  401: ADMIN_SESSION_ENDED,
  403: 'Bu əməliyyata icazəniz yoxdur.',
  404: 'Admin tapılmadı. Siyahı yeniləndi.',
  429: 'Çox cəhd edildi. Bir az sonra yenidən yoxlayın.',
};

async function adminsRequest<T>(path: string, token: string, method = 'GET', body?: unknown): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const { status } = response;
    const problem = (await response.json().catch(() => null)) as { code?: string } | null;
    const code = problem?.code;
    const message =
      (code && ADMIN_ERROR_BY_CODE[code]) || ADMIN_ERROR_BY_STATUS[status] || 'Əməliyyat alınmadı. Bir az sonra yenidən cəhd edin.';
    throw new AdminApiError(message, status, code);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

const adminPath = (id: string, action = '') => `/api/admin/admins/${encodeURIComponent(id)}${action}`;

/** Every admin, deactivated ones included. */
export const listAdmins = (token: string) =>
  adminsRequest<{ admins: ManagedAdmin[] }>('/api/admin/admins', token).then((r) => r.admins);

export const createAdmin = (input: { fullName: string; email: string; password: string }, token: string) =>
  adminsRequest<ManagedAdmin>('/api/admin/admins', token, 'POST', input);

export const renameAdmin = (id: string, fullName: string, token: string) =>
  adminsRequest<ManagedAdmin>(adminPath(id), token, 'PATCH', { fullName });

export const deactivateAdmin = (id: string, token: string) =>
  adminsRequest<void>(adminPath(id, '/deactivate'), token, 'POST');

export const reactivateAdmin = (id: string, token: string) =>
  adminsRequest<void>(adminPath(id, '/reactivate'), token, 'POST');

/** Another admin's password; your own goes through changeOwnAdminPassword. */
export const resetAdminPassword = (id: string, password: string, token: string) =>
  adminsRequest<void>(adminPath(id, '/reset-password'), token, 'POST', { password });

/** The old token stops working at once: store the returned one. */
export const changeOwnAdminPassword = (currentPassword: string, newPassword: string, token: string) =>
  adminsRequest<{ token: string }>('/api/admin/me/password', token, 'POST', { currentPassword, newPassword });

/** The «Mesajlar» list: messages from the public "Əlaqə" page, newest first. */
export const listContactMessages = (token: string) =>
  requestJson<ContactMessage[]>('/api/admin/contact-messages', { headers: { Authorization: `Bearer ${token}` } });

export const markContactMessageAsRead = (id: string, token: string) =>
  requestVoid(`/api/admin/contact-messages/${id}/read`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
