/**
 * ADMIN SESSION — one place that reacts to an ended admin session.
 * ---------------------------------------------------------------
 * The backend refuses a deactivated admin's token, or one from before a
 * password change or reset, with 401 on every endpoint. The services an admin
 * page uses call `sessionFetch` instead of `fetch`.
 *
 * It reacts only to a request that carried an ADMIN token: teachers, partners
 * and families share some of these services, and their 401s pass through
 * untouched, as do logins (no token). The mail site (src/mail) has its own
 * handling and doesn't use this.
 */
import { toast } from 'sonner';
import { useAdminStore } from '../store/useAdminStore';
import { OfflineError } from './net';

export const ADMIN_SESSION_ENDED = 'Sessiyanın vaxtı bitib, yenidən daxil olun.';

// Every admin token of this page load: a late answer may belong to a token
// the store no longer has.
const adminTokens = new Set<string>();
const remember = (token?: string) => {
  if (token) adminTokens.add(token);
};
remember(useAdminStore.getState().admin?.token);
useAdminStore.subscribe((state) => remember(state.admin?.token));

function bearerOf(init?: RequestInit): string | null {
  const value = new Headers(init?.headers).get('Authorization');
  return value?.startsWith('Bearer ') ? value.slice(7) : null;
}

/** `fetch`, except when an admin's token is refused (401):
 *  - the same admin has a newer token (changed password here or in another
 *    tab): the request is sent once more with it;
 *  - otherwise the admin is signed out and RequireAdminAuth shows
 *    /admin/login. The promise then never settles, so the page that is being
 *    left doesn't add its own error or show an empty list. */
export async function sessionFetch(input: URL | string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  const token = bearerOf(init);
  if (response.status !== 401 || !token || !adminTokens.has(token)) return response;

  const before = useAdminStore.getState().admin;
  // Another tab may have signed in again: read what is stored now.
  await useAdminStore.persist.rehydrate();
  const now = useAdminStore.getState().admin;

  if (now && now.token !== token) {
    // Someone else signed in here meanwhile: not their request.
    if (before && now.email !== before.email) return response;
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${now.token}`);
    const second = await fetch(input, { ...init, headers });
    if (second.status !== 401 || useAdminStore.getState().admin?.token !== now.token) return second;
  }

  // Requests that fail together share the toast (same id) and one redirect.
  useAdminStore.getState().logoutAdmin();
  toast.error(ADMIN_SESSION_ENDED, { id: 'admin-session' });
  return new Promise<never>(() => {});
}

/** The same, with a dropped connection as an OfflineError (see net.ts). */
export async function sessionFetchOrOffline(input: URL | string, init?: RequestInit): Promise<Response> {
  try {
    return await sessionFetch(input, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new OfflineError();
  }
}
