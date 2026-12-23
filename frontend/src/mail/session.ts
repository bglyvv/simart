import { create } from 'zustand';
import { toast } from 'sonner';
import copy from '../data/mail.json';
import { onUnauthorized } from '../lib/mailService';
import { useAdminStore, type AdminProfile } from '../store/useAdminStore';

/** Why the login page is showing, when the admin didn't sign out themselves. */
export const useMailSession = create<{ expired: boolean }>(() => ({ expired: false }));

export function mailToken(): string {
  return useAdminStore.getState().admin?.token ?? '';
}

/** Which admin this is: the token's subject, the same for every login of one
 *  account. '' when nobody is signed in. */
export function ownerOf(admin: AdminProfile | null): string {
  if (!admin) return '';
  try {
    const payload = admin.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { sub } = JSON.parse(atob(payload)) as { sub?: unknown };
    if (typeof sub === 'string' && sub) return sub.toLowerCase();
  } catch {
    // Not a token we can read; the address will do.
  }
  return admin.email.trim().toLowerCase();
}

export const mailOwner = () => ownerOf(useAdminStore.getState().admin);

/** Tokens of this session that a newer login of the same admin has replaced. */
const replaced = new Set<string>();

useAdminStore.subscribe(({ admin }, { admin: before }) => {
  if (admin?.token === before?.token) return;
  if (admin && before && ownerOf(admin) === ownerOf(before)) replaced.add(before.token);
  else replaced.clear();
});

/** Whether an answer to a call made with `token` is still for whoever is
 *  signed in now. */
export const isCurrentSession = (token: string) => token === mailToken() || replaced.has(token);

/** The API answered 401 to `token`. Another tab may have signed in since, and
 *  only this tab's copy is old, so storage is read before anything is cleared:
 *   - the same admin: the newer token, for the call to be repeated with;
 *   - another admin: their login stays, and this tab becomes theirs;
 *   - otherwise the session is over: back to the login page, with a message.
 *     An open letter waits in memory for the same admin (composeStore).
 *  A late 401 from an earlier session changes nothing. */
onUnauthorized(async (token) => {
  if (!token) return null;
  if (token !== mailToken()) return replaced.has(token) ? mailToken() : null;

  const owner = mailOwner();
  await useAdminStore.persist.rehydrate();
  const now = mailToken();
  if (now && now !== token) {
    if (mailOwner() === owner) return now;
    toast.info(copy.login.accountChanged, { id: 'account-changed', duration: 12_000 });
    return null;
  }
  useMailSession.setState({ expired: true });
  useAdminStore.getState().logoutAdmin();
  return null;
});
