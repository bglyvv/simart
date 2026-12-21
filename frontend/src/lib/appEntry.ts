/** Where a logged-in family enters the app: a child account goes straight to
 *  its home page; a parent goes to the add-child (link) page until there's a
 *  child, the family gate after that. null when nobody is logged in on this
 *  device. */
export function appEntryPath(hasParent: boolean, childCount: number, isChildAccount = false): string | null {
  if (isChildAccount) return '/ana-sehife';
  if (!hasParent) return null;
  return childCount === 0 ? '/usaq-elave-et' : '/aile-qapisi';
}
