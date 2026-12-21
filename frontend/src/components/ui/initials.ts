/** Up to two initials, uppercased with Azerbaijani rules (i → İ), so
 *  "ilkin" gives "İ", not "I". Empty for an empty name. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? [words[0], words[1]].map((w) => [...w][0]) : [...(words[0] ?? '')].slice(0, 2);
  return letters.join('').toLocaleUpperCase('az');
}

/** Avatar plus name for a plain-text label (dropdown options): no leading
 *  space when the avatar is empty («Heç biri»). */
export function avatarLabel(avatar: string | null | undefined, name: string): string {
  return [avatar?.trim(), name].filter(Boolean).join(' ');
}
