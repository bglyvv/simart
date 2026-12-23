/**
 * PARTNER SERVICE — backed by the real SimartBackend.Api
 * -------------------------------------------------------
 * `POST /api/partners/signup` (public, waits for the admin's approval),
 * `POST /api/partners/login`, the admin's partner list and approve/reject,
 * `GET /api/partners/vouchers/{code}`,
 * `POST /api/partners/vouchers/{code}/fulfill` — see backend/README.md,
 * "Vouchers and partners". A partner only ever sees/fulfills vouchers tied
 * to their own Rewards/DonationCampaigns; the backend returns 403 for any
 * other partner's code, even one guessed correctly.
 */
import { sessionFetchOrOffline } from './adminSession';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface PartnerLoginInput {
  email: string;
  password: string;
}

export interface PartnerAccount {
  partnerId: string;
  name: string;
  email: string;
  /** Send as `Authorization: Bearer {token}` on both voucher endpoints. */
  token: string;
}

export interface Voucher {
  id: string;
  code: string;
  childName: string;
  title: string;
  sourceType: 'reward_redemption' | 'donation';
  status: 'pending' | 'fulfilled';
  createdAt: string;
  fulfilledAt: string | null;
}

async function requestJson<TResult>(path: string, init?: RequestInit): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL(path, API_BASE_URL), init);
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `${init?.method ?? 'GET'} ${path} failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as TResult;
}

/** A failed signup/login/admin call: `status` is the HTTP status, `code` the
 *  server's machine code when it sent one (`pending_approval`, `rejected`,
 *  `email_taken`). The message is Azerbaijani: the server's text, or ours
 *  for a body-less answer (login's 401 has an empty body). */
export class PartnerApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'PartnerApiError';
    this.status = status;
    this.code = code;
  }
}

/** A 401 on an admin call: the admin's token expired or was replaced. */
const SESSION_EXPIRED = 'Sessiyanın vaxtı bitib, yenidən daxil olun.';

async function accountRequest<T>(
  path: string,
  init?: RequestInit & { token?: string; unauthorized?: string },
): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), { ...init, headers });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
    const status = response.status;
    // 401 means wrong credentials on login and an expired session anywhere
    // else; the server's own text (if any) is English, so it's never shown.
    if (status === 401) throw new PartnerApiError(init?.unauthorized ?? SESSION_EXPIRED, status);
    if (problem?.error) throw new PartnerApiError(problem.error, status, problem.code);
    if (status === 404) throw new PartnerApiError('Partnyor tapılmadı.', status);
    if (status === 403) throw new PartnerApiError('Bu əməliyyata icazəniz yoxdur.', status);
    if (status === 429) throw new PartnerApiError('Çox cəhd edildi. Bir az sonra yenidən yoxlayın.', status);
    throw new PartnerApiError('Əməliyyat uğursuz oldu.', status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Login. 401 (empty body) for wrong credentials, 403 with
 *  `pending_approval` / `rejected` for an account the admin hasn't let in. */
export function loginPartner(input: PartnerLoginInput): Promise<PartnerAccount> {
  return accountRequest<PartnerAccount>('/api/partners/login', {
    method: 'POST',
    body: JSON.stringify(input),
    unauthorized: 'E-poçt və ya şifrə yanlışdır.',
  });
}

/** Business type slugs; the labels live in `data/partnerAuth.json`. */
export type PartnerBusinessType = 'bookstore' | 'cafe' | 'bank' | 'toy_store' | 'education' | 'entertainment' | 'other';
export type PartnerStatus = 'pending' | 'active' | 'rejected';

/** Public signup. The account waits for the admin's approval: no token. */
export function signupPartner(input: {
  businessName: string;
  email: string;
  password: string;
  phone: string;
  businessType: PartnerBusinessType;
}): Promise<{ status: 'pending' }> {
  return accountRequest('/api/partners/signup', { method: 'POST', body: JSON.stringify(input) });
}

/** A row of the admin's partner list. Demo partners have no phone or type. */
export interface AdminPartner {
  partnerId: string;
  businessName: string;
  email: string;
  phone: string | null;
  businessType: string | null;
  status: PartnerStatus;
  createdAt: string;
  reviewedAt: string | null;
}

export const listPartners = (token: string, status?: PartnerStatus) =>
  accountRequest<AdminPartner[]>(`/api/admin/partners${status ? `?status=${status}` : ''}`, { token });
export const approvePartner = (id: string, token: string) =>
  accountRequest<void>(`/api/admin/partners/${encodeURIComponent(id)}/approve`, { method: 'POST', token });
export const rejectPartner = (id: string, token: string) =>
  accountRequest<void>(`/api/admin/partners/${encodeURIComponent(id)}/reject`, { method: 'POST', token });

export function fetchVoucher(code: string, token: string): Promise<Voucher> {
  return requestJson<Voucher>(`/api/partners/vouchers/${encodeURIComponent(code)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function fulfillVoucher(code: string, token: string): Promise<Voucher> {
  return requestJson<Voucher>(`/api/partners/vouchers/${encodeURIComponent(code)}/fulfill`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

/**
 * Reward proposals — a partner proposing a new addition to the reward
 * catalog. See backend/README.md's "Reward proposals" for the full
 * accept/edit/approve/reject lifecycle. `Events` is the full history,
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

export function submitRewardProposal(
  input: { title: string; description?: string; costXp: number; icon: string },
  token: string,
): Promise<RewardProposal> {
  return requestJson<RewardProposal>('/api/partners/reward-proposals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(input),
  });
}

/** This partner's own proposals, newest first. */
export function fetchPartnerRewardProposals(token: string): Promise<RewardProposal[]> {
  return requestJson<RewardProposal[]>('/api/partners/reward-proposals', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Signs off on the admin's edited terms — only valid while the proposal is
 * "admin_edited_pending_partner". Publishes immediately. */
export function approveRewardProposal(proposalId: string, token: string): Promise<RewardProposal> {
  return requestJson<RewardProposal>(`/api/partners/reward-proposals/${proposalId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** Turns down the admin's edited terms — loops back for another admin look. */
export function rejectRewardProposal(proposalId: string, note: string | undefined, token: string): Promise<RewardProposal> {
  return requestJson<RewardProposal>(`/api/partners/reward-proposals/${proposalId}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ note }),
  });
}
