/** Moves focus to a message's row. False when it isn't in the list. */
export function focusRow(list: HTMLElement | null, uid: number): boolean {
  const link = list?.querySelector<HTMLElement>(`li[data-uid="${uid}"] a`);
  link?.focus();
  link?.scrollIntoView({ block: 'nearest' });
  return !!link;
}
