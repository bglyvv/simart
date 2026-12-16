/** Feature switches for parts of the app that are built but hidden for now.
 *  Flip a flag back to `true` to bring that part back everywhere at once. */

/** The wallet ("Cüzdan", `/cüzdan`, WalletPage.tsx) and its parent side
 *  (the "Cib Pulu Göndər" allowance card in Settings). Hidden at the user's
 *  request (2026-12-16) for both parents and children. While off: no nav
 *  item or shortcut links to it, the Settings card and allowance
 *  notifications are hidden, and `/cüzdan` redirects to `/ana-sehife`.
 *  The page, its API client and the backend are untouched. */
export const WALLET_ENABLED = false;

export const WALLET_PATH = '/cüzdan';

/** False for a link target whose feature is switched off. Used by every
 *  list of links into the app (sidebar, home shortcuts, ...). */
export function isPathEnabled(path: string): boolean {
  if (path === WALLET_PATH) return WALLET_ENABLED;
  return true;
}
