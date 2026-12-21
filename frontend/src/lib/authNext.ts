/** The exam panel. Its login, signup and forgot-password pages are for
 *  child accounts only. */
export const EXAM_PANEL_PATH = '/imtahan-paneli';

/** True when the auth pages were opened for the exam panel: the kind is
 *  fixed to «Uşaq» and there is no switch. */
export function isChildOnlyNext(next: string | null): boolean {
  return next === EXAM_PANEL_PATH;
}

/** `?next=` on the login and signup pages: where to go after logging in.
 *  Only known in-app paths are accepted (never an outside URL):
 *  - `/imtahan-paneli` (the exam panel's login),
 *  - `/qosul/{CODE}` (an invite link opened while logged out). */
export function safeNext(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === EXAM_PANEL_PATH) return raw;
  if (/^\/qosul\/[A-Za-z0-9-]{4,16}$/.test(raw)) return raw;
  return null;
}

/** Builds a query string that keeps `next` (and the account kind) when moving
 *  between the login, signup and forgot-password pages. */
export function authQuery(next: string | null, kind?: string): string {
  const p = new URLSearchParams();
  if (kind) p.set('kind', kind);
  if (next) p.set('next', next);
  const q = p.toString();
  return q ? `?${q}` : '';
}

/** The error when a form with no account kind picked is sent (login and
 *  forgot-password reached from an invite link). */
export const KIND_REQUIRED = 'Əvvəlcə hesab növü seçilməlidir: «Uşaq» və ya «Valideyn».';

/** The kind the login and signup pages start on. An invite link
 *  (`next=/qosul/…`) can be meant for either side (a child uses a parent's
 *  code, a parent a child's), and a logged-out visitor can't preview it, so
 *  with no explicit `?kind=` nothing is preselected and the visitor picks. */
export function initialKind(kind: string | null, next: string | null): 'parent' | 'child' | null {
  if (isChildOnlyNext(next)) return 'child';
  if (kind === 'child' || kind === 'parent') return kind;
  if (next?.startsWith('/qosul/')) return null;
  return 'parent';
}
