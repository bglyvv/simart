/** Where a logged-in family enters the app: a child account goes straight to
 *  its home page; a parent goes to the add-child (link) page until there's a
 *  child, the parent dashboard after that (no profile picker or parent PIN:
 *  every account has its own login). null when nobody is logged in on this
 *  device. */
export function appEntryPath(hasParent: boolean, childCount: number, isChildAccount = false): string | null {
  if (isChildAccount) return '/ana-sehife';
  if (!hasParent) return null;
  return childCount === 0 ? '/usaq-elave-et' : '/analitika';
}
