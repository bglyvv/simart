/**
 * IDENTITY SERVICE — backed by the real SimartBackend.Api
 * ---------------------------------------------------------
 * `POST /api/identity/signup`, `POST /api/identity/login`, the child account
 * endpoints (signup, login, `/me`, invite codes, link and unlink — see
 * "Child accounts and linking (identity)" in backend/README.md), and
 * `GET /api/identity/families/{id}/children`, served by
 * `backend/src/SimartBackend.Api` (see backend/README.md — "Identity (account
 * creation + login)"). Signup auto-issues a bearer token (no separate login call
 * needed right after creating an account); `fetchFamilyChildren` requires that
 * token — the backend checks it's for the same familyId being
 * read/written. No refresh-token flow, so a token is only ever good for the 7 days
 * the backend issues it for.
 *
 * `LoginPage.tsx` calls `loginFamily` then `fetchFamilyChildren` to restore which
 * child profile(s) belong to a returning parent on a device with nothing cached
 * locally — login alone only ever returns family/parent info, never children.
 *
 * SignupPage also sets the local PIN gate (useAppStore.setPin) directly from what
 * the user just entered — that's a separate, unrelated bridge for
 * FamilyGatePage's local PIN check, not real verification against the backend.
 * LoginPage can't do the same (login verifies the password, not the PIN — there's
 * no PIN-verify endpoint), so a returning parent's local `pin` stays whatever was
 * already cached on that device (or the '1234' default on a brand-new one).
 */
import { fetchOrOffline, isOffline } from './net';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

export interface SignUpFamilyInput {
  fullName: string;
  email: string;
  password: string;
  pin: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface FamilyAccount {
  familyId: string;
  parentId: string;
  fullName: string;
  email: string;
  /** Send as `Authorization: Bearer {token}`. */
  token: string;
}

export interface ChildAccount {
  childId: string;
  familyId: string;
  name: string;
  avatarEmoji: string;
  gender: string;
  dateOfBirth: string;
  city: string;
  /** The school's plain name, or null when none was given. */
  school?: string | null;
  /** Whether a parent has set a PIN for this child — never the PIN itself.
   * Gates one sibling switching into another's account; see
   * verifyChildPin/setChildPin below. */
  hasPin: boolean;
  /** True for a child with its own login (email + password). Only these can
   *  be unlinked from a family. Absent on very old responses. */
  hasLogin?: boolean;
  email?: string | null;
}

async function postJson<TResult>(path: string, body: unknown, token?: string): Promise<TResult> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(new URL(path, API_BASE_URL), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `POST ${path} failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as TResult;
}

/** For ForgotPassword/ResetPassword/ChangePin — all return 204 No Content on
 * success, no body to parse (postJson would throw trying to parse an empty
 * response). */
async function postVoid(path: string, body: unknown, token?: string): Promise<void> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(new URL(path, API_BASE_URL), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `POST ${path} failed: ${response.status} ${response.statusText}`);
  }
}

export function signUpFamily(input: SignUpFamilyInput): Promise<FamilyAccount> {
  return postJson('/api/identity/signup', input);
}

export function loginFamily(input: LoginInput): Promise<FamilyAccount> {
  return postJson('/api/identity/login', input);
}

/** POST /api/identity/forgot-password — always resolves, whether or not the email
 * matches a real account (the backend never reveals which — see
 * ForgotPasswordCommandHandler's doc comment). If it does, a reset email goes out
 * via Resend; the frontend should show the same generic message regardless. */
export function forgotPassword(email: string, kind: AccountKind = 'parent'): Promise<void> {
  return postVoid('/api/identity/forgot-password', { email, kind });
}

/** POST /api/identity/reset-password — token comes from the link in the reset
 * email (`?token=` on ResetPasswordPage's route). Throws if the token is
 * missing/expired/already used — same message for all three, so this can't be
 * used to probe which case occurred. */
export function resetPassword(token: string, newPassword: string): Promise<void> {
  return postVoid('/api/identity/reset-password', { token, newPassword });
}

/** POST /api/identity/verify-pin — checks the supplied PIN against the caller's
 * own backend-stored hash (the token's own subject, never a parentId the
 * caller passes in). A plain true/false answer, not a 401/403 on a wrong
 * PIN — the bearer token alone already proves "this session is this parent";
 * what's being checked is "do they currently know the PIN." */
export async function verifyPin(pin: string, token: string): Promise<boolean> {
  const result = await postJson<{ valid: boolean }>('/api/identity/verify-pin', { pin }, token);
  return result.valid;
}

/** POST /api/identity/change-pin — requires the current PIN (re-verified
 * server-side before anything is written) alongside the new one. Throws with
 * an English backend message on a wrong current PIN or a malformed new one
 * (not exactly 4 digits) — same known-substring-to-Azerbaijani mapping
 * pattern as every other backend error surfaced in this app's UI. */
export function changePin(currentPin: string, newPin: string, token: string): Promise<void> {
  return postVoid('/api/identity/change-pin', { currentPin, newPin }, token);
}

/** POST /api/identity/children/{childId}/verify-pin — checks a child's own,
 * optional PIN (gates one sibling switching into another's account; see
 * Child.PinHash's doc comment in the backend). A plain true/false answer,
 * same posture as verifyPin above — this isn't itself a 401/403 boundary,
 * the bearer token (any family member's session) already proves "this is a
 * legitimate attempt to use this family's app." Resolves true when the
 * target child has no PIN set at all. */
export async function verifyChildPin(childId: string, pin: string, token: string): Promise<boolean> {
  const result = await postJson<{ valid: boolean }>(`/api/identity/children/${childId}/verify-pin`, { pin }, token);
  return result.valid;
}

/** POST /api/identity/children/{childId}/set-pin — a parent setting (or,
 * with newPin null, clearing) their own child's PIN directly; unlike
 * changePin there's no "current PIN" to prove first, since the parent
 * administers this on the child's behalf. */
export function setChildPin(childId: string, newPin: string | null, token: string, currentPin?: string): Promise<void> {
  // A child account changing its own PIN must prove the current one; a
  // parent sets or clears it without.
  return postVoid(`/api/identity/children/${childId}/set-pin`, currentPin ? { newPin, currentPin } : { newPin }, token);
}

export interface ChildProfileChangeRequest {
  id: string;
  childId: string;
  currentName: string;
  newName: string;
  newAvatarEmoji: string;
  /** Whether the request changes the school (then `newSchool` null = clear). */
  changesSchool?: boolean;
  /** The child's school now. */
  currentSchool?: string | null;
  newSchool?: string | null;
  status: string;
  requestedAt: string;
}

/** POST /api/identity/children/{childId}/profile-change-requests — a child
 * proposing their own new name/avatar. Never applied immediately; held
 * pending until a parent approves/rejects it via the two endpoints below.
 * Throws (409) if that child already has one pending. */
export function requestProfileChange(
  childId: string,
  newName: string,
  newAvatarEmoji: string,
  token: string,
  /** Omit (undefined) to leave the school alone; null or '' clears it. */
  newSchool?: string | null,
): Promise<ChildProfileChangeRequest> {
  const body = newSchool === undefined ? { newName, newAvatarEmoji } : { newName, newAvatarEmoji, newSchool };
  return postJson(`/api/identity/children/${childId}/profile-change-requests`, body, token);
}

/** GET /api/identity/children/{childId}/profile-change-requests/pending — a
 * child's own "is my request still pending" check. Resolves null (204) when
 * there's nothing outstanding. */
export async function fetchPendingProfileChangeRequest(
  childId: string,
  token: string,
): Promise<ChildProfileChangeRequest | null> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL(`/api/identity/children/${childId}/profile-change-requests/pending`, API_BASE_URL), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (response.status === 204) return null;
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `GET pending profile change failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as ChildProfileChangeRequest;
}

/** GET /api/identity/families/{familyId}/profile-change-requests/pending —
 * the parent's own review queue, every pending request across the family's
 * children. */
export async function fetchPendingProfileChangeRequests(
  familyId: string,
  token: string,
): Promise<ChildProfileChangeRequest[]> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL(`/api/identity/families/${familyId}/profile-change-requests/pending`, API_BASE_URL), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `GET pending profile change requests failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as ChildProfileChangeRequest[];
}

/** POST /api/identity/profile-change-requests/{requestId}/approve — applies
 * the request's new name/avatar to the child and marks it resolved. */
export function approveProfileChangeRequest(requestId: string, token: string): Promise<void> {
  return postVoid(`/api/identity/profile-change-requests/${requestId}/approve`, {}, token);
}

/** POST /api/identity/profile-change-requests/{requestId}/reject — marks
 * the request resolved without changing the child. */
export function rejectProfileChangeRequest(requestId: string, token: string): Promise<void> {
  return postVoid(`/api/identity/profile-change-requests/${requestId}/reject`, {}, token);
}

export async function fetchFamilyChildren(familyId: string, token: string): Promise<ChildAccount[]> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }

  const response = await fetch(new URL(`/api/identity/families/${familyId}/children`, API_BASE_URL), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(problem?.error ?? `GET children failed: ${response.status} ${response.statusText}`);
  }

  return (await response.json()) as ChildAccount[];
}

// ---------------------------------------------------------------------------
// Child accounts and linking (2026-12-21)
// ---------------------------------------------------------------------------

export type AccountKind = 'parent' | 'child';

/** An error the identity API answered with: the Azerbaijani (or, for a few
 *  old endpoints, English) text plus the HTTP status and the optional
 *  machine `code` (`already_linked`, `family_full`, `parent_required`, …). */
export class IdentityApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'IdentityApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(method: string, path: string, token?: string, body?: unknown): Promise<T> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  }
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchOrOffline(new URL(path, API_BASE_URL), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw new IdentityApiError(problem?.error ?? `${method} ${path}: ${response.status}`, response.status, problem?.code);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface FamilyParent {
  parentId: string;
  fullName: string;
}

export interface ChildAccountSessionDTO {
  childId: string;
  familyId: string;
  email: string;
  /** Present on signup/login; `/me` and link don't return one (a child token
   *  never goes stale). */
  token?: string;
  child: ChildAccount;
  linked: boolean;
  parents: FamilyParent[];
}

export interface ParentMe {
  kind: 'parent';
  parentId: string;
  familyId: string;
  fullName: string;
  email: string;
  /** Always a fresh token: a link can move the parent into another family. */
  token: string;
  children: ChildAccount[];
  parents: FamilyParent[];
}

export type ChildMe = { kind: 'child' } & ChildAccountSessionDTO;
export type Me = ParentMe | ChildMe;

export interface SignUpChildInput {
  name: string;
  email: string;
  password: string;
  pin: string;
  avatarEmoji: string;
  gender: 'boy' | 'girl';
  /** 'YYYY-MM-DD' */
  dateOfBirth: string;
  city: string;
  /** Optional school name; null or omitted for none. */
  school?: string | null;
}

export function signUpChild(input: SignUpChildInput): Promise<ChildAccountSessionDTO> {
  return request('POST', '/api/identity/child/signup', undefined, input);
}

export function loginChild(input: LoginInput): Promise<ChildAccountSessionDTO> {
  return request('POST', '/api/identity/child/login', undefined, input);
}

/** GET /api/identity/me — the caller's link state (the other side may have
 *  linked or unlinked since). 401 when the account has been deactivated. */
export function fetchMe(token: string): Promise<Me> {
  return request('GET', '/api/identity/me', token);
}

export interface InviteInfo {
  /** "ABCD-2345" */
  code: string;
  /** ".../qosul/ABCD2345" — what the QR encodes. */
  url: string;
}

export function fetchInvite(token: string): Promise<InviteInfo> {
  return request('GET', '/api/identity/invite', token);
}

export function regenerateInvite(token: string): Promise<InviteInfo> {
  return request('POST', '/api/identity/invite/regenerate', token, {});
}

export interface InvitePreview {
  kind: AccountKind;
  name: string;
}

export function previewInvite(code: string, token: string): Promise<InvitePreview> {
  return request('GET', `/api/identity/invite/${encodeURIComponent(code)}`, token);
}

/** POST /api/identity/link — returns the caller's `/me` shape. */
export function linkAccount(code: string, token: string): Promise<Me> {
  return request('POST', '/api/identity/link', token, { code });
}

/** POST …/families/{familyId}/children/{childId}/unlink — the parent's `/me`. */
export function unlinkChild(familyId: string, childId: string, token: string): Promise<ParentMe> {
  return request('POST', `/api/identity/families/${familyId}/children/${childId}/unlink`, token, {});
}

/** Pulls an invite code out of whatever was typed or scanned: a bare code in
 *  any case, with spaces or a dash, or a `/qosul/{CODE}` link. Returns the
 *  8 characters without a dash, or null when it doesn't look like a code. */
export function normalizeInviteCode(raw: string): string | null {
  let text = raw.trim();
  const m = text.match(/\/qosul\/([^/?#\s]+)/i);
  if (m) {
    try {
      text = decodeURIComponent(m[1]);
    } catch {
      text = m[1];
    }
  }
  const code = text.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? code : null;
}

/** "ABCD2345" → "ABCD-2345". */
export function formatInviteCode(code: string): string {
  const c = code.replace(/-/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : code;
}

/** Azerbaijani text for a failed preview/link, worded for the viewer. The
 *  409 link conflicts (`code`) are mapped per viewer, because the backend's
 *  text is written from the parent's side («Bu uşağın ailəsində…»). Other
 *  backend texts for these endpoints are already Azerbaijani and pass through;
 *  offline, 401/403/404/429 and anything unknown get our own text. */
export function linkErrorText(err: unknown, viewer: AccountKind = 'parent'): string {
  const child = viewer === 'child';
  if (isOffline(err)) return (err as Error).message;
  if (err instanceof IdentityApiError) {
    switch (err.code) {
      case 'family_full':
        return child ? CHILD_FAMILY_FULL : 'Bu uşağın ailəsində artıq iki valideyn var.';
      case 'both_have_families':
        return child
          ? 'Bağlamaq mümkün deyil: bu valideynin artıq başqa üzvləri olan öz ailəsi var.'
          : 'Bağlamaq mümkün deyil: uşağın artıq valideyni var, sizin ailənizdə isə başqa üzvlər var.';
      case 'already_linked':
        return child ? 'Bu valideynlə artıq bir ailədəsən.' : 'Bu uşaq artıq ailənizdədir.';
      case 'wrong_code_kind':
        return wrongKindText(viewer);
    }
    if (err.status === 429) return child ? 'Çox cəhd edildi. Bir az sonra yenidən yoxla.' : 'Çox cəhd edildi. Bir az sonra yenidən yoxlayın.';
    if (err.status === 401) return child ? 'Sessiyanın vaxtı bitib. Yenidən daxil ol.' : 'Sessiyanın vaxtı bitib. Yenidən daxil olun.';
    if (err.status === 403) return child ? 'Bu əməliyyat üçün icazən yoxdur.' : 'Bu əməliyyat üçün icazəniz yoxdur.';
    if (err.status === 404) return 'Bu kodla hesab tapılmadı.';
    if (/[əğıöüşçİ]/i.test(err.message)) return err.message;
  }
  return child ? 'Əməliyyat alınmadı. Yenidən cəhd et.' : 'Əməliyyat alınmadı. Yenidən cəhd edin.';
}

const CHILD_FAMILY_FULL = 'Sənin ailəndə artıq iki valideyn var.';

/** The viewer's side of a link, for the confirm before linking (built by
 *  `useLinkContext` from the store, so `JoinByCodePage` and `InviteCard`
 *  can't drift).
 *  - parent: whether their family already has other members (a child or a
 *    second parent);
 *  - child: how many parents its family has (0 = not linked). */
export type LinkContext =
  | { viewer: 'parent'; familyHasOthers: boolean }
  | { viewer: 'child'; parentCount: number };

/** Why linking can't work at all, known before asking the server: only a
 *  child whose family already has two parents (the backend's `family_full`).
 *  Null when linking may go ahead. */
export function linkBlockedText(ctx: LinkContext): string | null {
  return ctx.viewer === 'child' && ctx.parentCount >= 2 ? CHILD_FAMILY_FULL : null;
}

/** What linking will do, from the viewer's side. The rules are the identity
 *  contract's (`decideLink`): a parentless child moves into the parent's
 *  family; a parent alone in their family (no children) joins a child's
 *  one-parent family as its second parent; a child's family with 2 parents
 *  is full; anything else is `both_have_families`.
 *  - unlinked child + parent's code: the child joins the parent's family;
 *  - linked child (1 parent) + a parent's code: that parent joins the child's
 *    family, which only works if the parent has no family of their own;
 *  - linked child (2 parents): blocked (see `linkBlockedText`);
 *  - parent whose family has members: the child joins it;
 *  - parent alone: either the child joins them, or (if the child already
 *    has a parent) they join the child's family as the second parent. */
export function linkOutcomeText(name: string, ctx: LinkContext): string {
  if (ctx.viewer === 'child') {
    if (ctx.parentCount >= 2) return CHILD_FAMILY_FULL;
    if (ctx.parentCount === 1) {
      return `${name} ailənə ikinci valideyn kimi qoşulacaq. Onun artıq başqa üzvləri olan öz ailəsi varsa, bağlamaq mümkün olmayacaq.`;
    }
    return `${name} sənin valideynin olacaq: sən onun ailəsinə qoşulacaqsan və Sosial bölmə açılacaq.`;
  }
  if (ctx.familyHasOthers) return `${name} övladınız kimi ailənizə qoşulacaq.`;
  return `${name} övladınız kimi ailənizə qoşulacaq. Onun artıq bir valideyni varsa, siz onların ailəsinə ikinci valideyn kimi qoşulacaqsınız.`;
}

/** The success toast after linking: «sən» for a child, «siz» for a parent. */
export function linkedToastText(name: string, viewer: AccountKind): string {
  return viewer === 'child' ? `${name} ilə bağlandın.` : `${name} ilə bağlandınız.`;
}

/** The text shown when a code of the wrong kind was entered (the same rule
 *  the backend enforces with `wrong_code_kind`). */
export function wrongKindText(own: AccountKind): string {
  return own === 'child'
    ? 'Bu uşaq kodudur. Uşaq hesabını yalnız valideynin kodu ilə bağlamaq olar.'
    : 'Bu valideyn kodudur. Valideyn hesabını yalnız uşağın kodu ilə bağlamaq olar.';
}
