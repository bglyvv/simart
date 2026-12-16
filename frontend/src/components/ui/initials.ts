/** Up to two initials, uppercased with Azerbaijani rules (i → İ), so
 *  "ilkin" gives "İ", not "I". Empty for an empty name. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? [words[0], words[1]].map((w) => [...w][0]) : [...(words[0] ?? '')].slice(0, 2);
  return letters.join('').toLocaleUpperCase('az');
}
