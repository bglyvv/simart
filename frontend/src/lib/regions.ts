import type { SelectGroup } from '../components/ui/Select';
import data from '../data/regions.json';

/** Azerbaijani alphabet order (the CLDR `az` collation: x after h, q after
 *  k, ı before i). `localeCompare(…, 'az')` isn't used because many browsers
 *  ship no `az` collation (Chromium falls back to en-GB, putting Ş among the
 *  S's and X at the end), so the order would differ per browser. */
const AZ_ALPHABET = 'abcçdeəfgğhxıijkqlmnoöprsştuüvyz';
const AZ_RANK = new Map([...AZ_ALPHABET].map((ch, i) => [ch, i]));

function byAz(a: string, b: string): number {
  const x = a.toLocaleLowerCase('az');
  const y = b.toLocaleLowerCase('az');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const rx = AZ_RANK.get(x[i]);
    const ry = AZ_RANK.get(y[i]);
    // Letters in alphabet order; anything else (space, punctuation) first.
    if (rx !== undefined && ry !== undefined) return rx - ry;
    if (rx === undefined && ry === undefined) return x[i] < y[i] ? -1 : 1;
    return rx === undefined ? -1 : 1;
  }
  return x.length - y.length;
}

/** The fixed list, each group sorted with Azerbaijani collation. */
const GROUPS: SelectGroup[] = [
  { label: 'Şəhərlər', values: data.cities },
  { label: 'Rayonlar', values: data.rayons },
  { label: 'Naxçıvan MR', values: data.nakhchivan },
].map(({ label, values }) => ({
  label,
  options: [...values].sort(byAz).map((v) => ({ value: v, label: v })),
}));

const KNOWN = new Set(GROUPS.flatMap((g) => g.options.map((o) => o.value)));

export function isKnownRegion(value: string): boolean {
  return KNOWN.has(value);
}

/** Options for a "Şəhər / rayon" Select. A current value that isn't in the
 *  list (free text typed before the dropdown existed, e.g. "Baku") is kept
 *  as its own first group, so it still shows and can be re-picked. */
export function regionOptions(current?: string): SelectGroup[] {
  const extra = current?.trim();
  if (!extra || KNOWN.has(extra)) return GROUPS;
  return [{ label: 'Hazırkı dəyər', options: [{ value: extra, label: extra }] }, ...GROUPS];
}
